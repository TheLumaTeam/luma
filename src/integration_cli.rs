use anyhow::{Result, bail};
use std::{collections::BTreeMap, path::Path};

use crate::mcp::catalog::{Catalog, CatalogEntry, CatalogOption};

pub fn handles(args: &[String]) -> bool {
    matches!(
        args.first().map(String::as_str),
        Some("plugins" | "mcp" | "voice")
    )
}

pub fn run(args: &[String]) -> Result<()> {
    let Some(group) = args.first().map(String::as_str) else {
        return Ok(());
    };
    let action = args.get(1).map(String::as_str).unwrap_or("list");
    let values = &args[2..];
    match (group, action) {
        ("plugins", "list") => {
            let entries = crate::plugins::PluginManager.list()?;
            if entries.is_empty() {
                println!("No native Luma plugins installed.");
            }
            for (record, manifest) in entries {
                println!(
                    "{}  {} v{}  {}\n  {}\n  tools: {}",
                    record.id,
                    manifest.name,
                    manifest.version,
                    if record.enabled {
                        "enabled"
                    } else {
                        "disabled"
                    },
                    manifest.description,
                    manifest
                        .tools
                        .iter()
                        .map(|tool| tool.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                );
            }
        }
        ("plugins", "install") => {
            let path = one(values, "luma plugins install <path>")?;
            let record = crate::plugins::PluginManager.install(Path::new(path))?;
            println!(
                "Installed {} (disabled). Inspect it, then run: luma plugins enable {}",
                record.id, record.id
            );
        }
        ("plugins", "enable" | "disable") => {
            let id = one(values, "luma plugins enable|disable <id>")?;
            let record = crate::plugins::PluginManager.set_enabled(id, action == "enable")?;
            println!(
                "{}: {}",
                record.id,
                if record.enabled {
                    "enabled"
                } else {
                    "disabled"
                }
            );
        }
        ("plugins", "uninstall") => {
            let id = one(values, "luma plugins uninstall <id>")?;
            if !crate::plugins::PluginManager.uninstall(id)? {
                bail!("plugin not installed: {id}");
            }
            println!("Uninstalled plugin {id}.");
        }
        ("mcp", "list") => {
            let servers = crate::mcp::McpManager.list()?;
            if servers.is_empty() {
                println!("No MCP servers configured.");
            }
            for server in servers {
                let endpoint = match server.transport {
                    crate::mcp::McpTransport::Stdio => {
                        format!("{} {}", server.command, server.args.join(" "))
                    }
                    crate::mcp::McpTransport::Http => server.url.unwrap_or_default(),
                };
                println!(
                    "{}  {}  {:?}  {}",
                    server.id,
                    if server.enabled {
                        "enabled"
                    } else {
                        "disabled"
                    },
                    server.transport,
                    endpoint
                );
            }
        }
        ("mcp", "catalog" | "search") => {
            let (query, category) = catalog_filters(values)?;
            let catalog = crate::mcp::catalog::load_blocking()?;
            print_catalog_status(&catalog);
            let installed = crate::mcp::McpManager.list()?;
            let mut matches: Vec<_> = catalog
                .entries
                .iter()
                .filter(|entry| {
                    category.is_none_or(|category| entry.category == category)
                        && matches_query(entry, &query)
                })
                .collect();
            matches.sort_by_key(|entry| (&entry.category, &entry.id));
            if matches.is_empty() {
                println!("No MCP servers match.");
            }
            let mut heading = "";
            for entry in matches {
                if entry.category != heading {
                    heading = &entry.category;
                    println!("\n{heading}");
                }
                let state = if installed
                    .iter()
                    .any(|server| server.catalog_id.as_deref() == Some(&entry.id))
                {
                    "  [installed]"
                } else if !entry.options.iter().any(|option| option.is_installable()) {
                    "  [needs OAuth, not supported yet]"
                } else {
                    ""
                };
                println!("  {}  {}{state}", entry.id, entry.description);
            }
            println!("\nDetails: luma mcp info <id>");
        }
        ("mcp", "info") => {
            let id = one(values, "luma mcp info <id>")?;
            let catalog = crate::mcp::catalog::load_blocking()?;
            print_catalog_status(&catalog);
            print_entry(find_entry(&catalog, id)?);
        }
        ("mcp", "install") => {
            let request = parse_install(values, |name| std::env::var(name).ok())?;
            // `info` and `catalog` save what the user saw; only fetch if
            // nothing has been browsed yet.
            let catalog = match crate::mcp::catalog::browsed() {
                Ok(catalog) => catalog,
                Err(_) => crate::mcp::catalog::load_blocking()?,
            };
            print_catalog_status(&catalog);
            let entry = find_entry(&catalog, &request.id)?;
            let option_id = match &request.option {
                Some(option) => option.as_str(),
                None => entry
                    .options
                    .iter()
                    .find(|option| option.is_installable())
                    .map(|option| option.id.as_str())
                    .ok_or_else(|| {
                        anyhow::anyhow!(
                            "'{}' needs OAuth sign-in, which Luma does not support yet",
                            entry.name
                        )
                    })?,
            };
            let server = crate::mcp::McpManager.insert(crate::mcp::catalog::server_config(
                entry,
                option_id,
                &request.inputs,
            )?)?;
            if let Some(option) = entry.options.iter().find(|option| option.id == option_id) {
                // The template, not the saved values, so secrets stay off screen.
                println!("{}", describe_option(option));
            }
            println!(
                "Installed {} (disabled). Run `luma mcp tools {}` to inspect its tools, then `luma mcp enable {}`.",
                server.id, server.id, server.id
            );
        }
        ("mcp", "add") => {
            if values.len() < 2 {
                bail!("usage: luma mcp add <id> <command> [args...] [--env KEY=VALUE]");
            }
            let id = values[0].clone();
            let command = values[1].clone();
            let mut server_args = Vec::new();
            let mut env = BTreeMap::new();
            let mut index = 2;
            while index < values.len() {
                if values[index] == "--env" {
                    index += 1;
                    let pair = values
                        .get(index)
                        .ok_or_else(|| anyhow::anyhow!("--env requires KEY=VALUE"))?;
                    let (key, value) = pair
                        .split_once('=')
                        .ok_or_else(|| anyhow::anyhow!("--env requires KEY=VALUE"))?;
                    if key.is_empty() {
                        bail!("environment variable name cannot be empty");
                    }
                    env.insert(key.to_owned(), value.to_owned());
                } else {
                    server_args.push(values[index].clone());
                }
                index += 1;
            }
            let server = crate::mcp::McpManager.add(id, command, server_args, env)?;
            println!(
                "Registered MCP server {} (disabled). Run `luma mcp tools {}` to inspect its tools, then enable it.",
                server.id, server.id
            );
        }
        ("mcp", "add-http") => {
            if values.len() < 2 {
                bail!("usage: luma mcp add-http <id> <https-url> [--header KEY=VALUE]");
            }
            let id = values[0].clone();
            let url = values[1].clone();
            let mut headers = BTreeMap::new();
            let mut index = 2;
            while index < values.len() {
                if values[index] != "--header" {
                    bail!(
                        "unexpected argument '{}'; use repeatable --header KEY=VALUE",
                        values[index]
                    );
                }
                index += 1;
                let pair = values
                    .get(index)
                    .ok_or_else(|| anyhow::anyhow!("--header requires KEY=VALUE"))?;
                let (key, value) = pair
                    .split_once('=')
                    .ok_or_else(|| anyhow::anyhow!("--header requires KEY=VALUE"))?;
                if key.is_empty() {
                    bail!("header name cannot be empty");
                }
                headers.insert(key.to_owned(), value.to_owned());
                index += 1;
            }
            let server = crate::mcp::McpManager.add_http(id, url, headers)?;
            println!(
                "Registered HTTP MCP server {} (disabled). Run `luma mcp tools {}` to inspect its tools, then enable it.",
                server.id, server.id
            );
        }
        ("mcp", "enable" | "disable") => {
            let id = one(values, "luma mcp enable|disable <id>")?;
            let server = crate::mcp::McpManager.set_enabled(id, action == "enable")?;
            println!(
                "{}: {}",
                server.id,
                if server.enabled {
                    "enabled"
                } else {
                    "disabled"
                }
            );
        }
        ("mcp", "remove") => {
            let id = one(values, "luma mcp remove <id>")?;
            if !crate::mcp::McpManager.remove(id)? {
                bail!("MCP server not found: {id}");
            }
            println!("Removed MCP server {id}.");
        }
        ("mcp", "tools") => {
            let id = one(values, "luma mcp tools <id>")?;
            let tools = crate::mcp::McpManager.tools(id)?;
            if tools.is_empty() {
                println!("This MCP server exposes no tools.");
            }
            for tool in tools {
                println!(
                    "{}\n  {}\n  {}",
                    tool.name, tool.description, tool.input_schema
                );
            }
        }
        ("voice", "config" | "list") => {
            let settings = crate::voice::config::load();
            println!("STT provider:    {}", settings.stt_provider);
            println!(
                "STT model:       {}",
                settings.stt_model.as_deref().unwrap_or("(default)")
            );
            println!(
                "STT model dir:   {}",
                settings.stt_model_dir.as_deref().unwrap_or("(default)")
            );
            println!("Recognition lang: {}", settings.recognition_language);
            println!("TTS provider:    {}", settings.tts_provider);
            println!(
                "TTS voice:       {}",
                settings.voice.as_deref().unwrap_or("(default)")
            );
            println!(
                "TTS voice dir:   {}",
                settings.tts_voice_dir.as_deref().unwrap_or("(default)")
            );
            println!("Synthesis lang:  {}", settings.synthesis_language);
            println!("Speech speed:    {}", settings.speech_speed);
            println!(
                "Audio input:     {}",
                settings.audio_input.as_deref().unwrap_or("(default)")
            );
            println!(
                "Audio output:    {}",
                settings.audio_output.as_deref().unwrap_or("(default)")
            );
        }
        ("voice", "models") => {
            let catalog = crate::voice::VoiceService::new().catalog();
            if catalog.stt_models.is_empty() {
                println!(
                    "No STT models installed. Put whisper.cpp ggml-*.bin files in {:?} and set the model dir, or pass --model to `voice transcribe`.",
                    crate::voice::engine::stt_model_dir()
                );
            }
            for model in catalog.stt_models {
                println!("STT: {}  ({})", model.id, model.path);
            }
            if catalog.tts_voices.is_empty() {
                println!(
                    "No TTS voices installed. Put Piper .onnx voices in {:?}.",
                    crate::voice::engine::tts_voice_dir()
                );
            }
            for voice in catalog.tts_voices {
                println!(
                    "TTS: {}  [{}]  ({})",
                    voice.name,
                    voice.language.as_deref().unwrap_or("?"),
                    voice.path.as_deref().unwrap_or("system")
                );
            }
        }
        ("voice", "voices") => {
            let catalog = crate::voice::VoiceService::new().catalog();
            for voice in catalog.tts_voices {
                println!(
                    "{}  {}  {}",
                    voice.id,
                    voice.language.as_deref().unwrap_or("?"),
                    if voice.has_config { "piper" } else { "system" }
                );
            }
        }
        ("voice", "devices") => {
            let service = crate::voice::VoiceService::new();
            println!("Input devices:");
            let inputs = service.devices(crate::voice::audio::DeviceKind::Input);
            for device in inputs {
                println!(
                    "  {}  {}",
                    device.id,
                    if device.is_default { "(default)" } else { "" }
                );
            }
            println!("Output devices:");
            let outputs = service.devices(crate::voice::audio::DeviceKind::Output);
            for device in outputs {
                println!(
                    "  {}  {}",
                    device.id,
                    if device.is_default { "(default)" } else { "" }
                );
            }
        }
        ("voice", "transcribe") => {
            // luma voice transcribe <file.wav> [--model PATH] [--lang en]
            let file = one(values, "luma voice transcribe <file.wav>")?;
            let mut model = None;
            let mut language = None;
            let mut rest = values.iter().skip(1);
            while let Some(value) = rest.next() {
                match value.as_str() {
                    "--model" => model = rest.next().map(String::as_str),
                    "--lang" => language = rest.next().map(String::as_str),
                    _ => bail!("unknown option `{value}`; use --model PATH and --lang en"),
                }
            }
            let service = crate::voice::VoiceService::new();
            let result = service.transcribe_file(
                Path::new(file),
                model.map(str::to_string),
                language.map(str::to_string),
            )?;
            println!(
                "[{}] {}",
                result.language.as_deref().unwrap_or("?"),
                result.text
            );
            for segment in &result.segments {
                println!(
                    "  {:6.2}->{:6.2}  {}",
                    segment.start, segment.end, segment.text
                );
            }
        }
        ("voice", "say") => {
            // luma voice say <text> [--voice ID] [--out path.wav]
            let text = values.first().map(String::as_str).unwrap_or_default();
            if text.is_empty() && values.len() > 1 {
                bail!("usage: luma voice say <text> [--voice ID] [--out path.wav]");
            }
            let mut voice = None;
            let mut output = None;
            let mut rest = values.iter().skip(1);
            while let Some(value) = rest.next() {
                match value.as_str() {
                    "--voice" => voice = rest.next().map(String::as_str),
                    "--out" => output = rest.next().map(String::as_str),
                    _ => {}
                }
            }
            let service = crate::voice::VoiceService::new();
            let path = service.synthesize(
                text,
                voice.map(str::to_string),
                output.map(std::path::PathBuf::from),
            )?;
            println!("Synthesized to {}.", path.display());
            // Play it back on the configured output device, waiting for it to finish.
            let backend = crate::voice::audio::default_backend();
            let mut playback = backend
                .play(&path)
                .map_err(|error| anyhow::anyhow!("playback failed: {error}"))?;
            while playback.is_running() {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            let _ = std::fs::remove_file(&path);
        }
        ("voice", "set") => {
            // luma voice set <key> <value>
            let key = one(values, "luma voice set <key> <value>")?;
            let value = values
                .get(1)
                .map(String::as_str)
                .ok_or_else(|| anyhow::anyhow!("luma voice set <key> <value> requires a value"))?;
            let service = crate::voice::VoiceService::new();
            let mut settings = service.config();
            match key {
                "stt_model" => settings.stt_model = Some(value.to_string()),
                "stt_model_dir" => settings.stt_model_dir = Some(value.to_string()),
                "recognition_language" => settings.recognition_language = value.to_string(),
                "stt_provider" => settings.stt_provider = value.to_string(),
                "tts_model" => settings.tts_model = Some(value.to_string()),
                "tts_voice_dir" => settings.tts_voice_dir = Some(value.to_string()),
                "tts_provider" => settings.tts_provider = value.to_string(),
                "voice" => settings.voice = Some(value.to_string()),
                "synthesis_language" => settings.synthesis_language = value.to_string(),
                "speech_speed" => {
                    settings.speech_speed = value
                        .parse()
                        .map_err(|_| anyhow::anyhow!("speech_speed must be a number"))?
                }
                "audio_input" => settings.audio_input = Some(value.to_string()),
                "audio_output" => settings.audio_output = Some(value.to_string()),
                _ => bail!("unknown voice setting `{key}`"),
            }
            settings.normalize();
            service.save_config(&settings)?;
            println!("Saved voice setting {key}={value}.");
        }
        ("voice", "live") => {
            let service = crate::voice::VoiceService::new();
            let settings = service.config();
            let stt = crate::voice::stt::provider_for(&settings);
            if !stt.available() {
                bail!(
                    "{}",
                    stt.availability_hint()
                        .unwrap_or_else(|| "STT unavailable".into())
                );
            }
            let mut live_settings = crate::voice::live::LiveSettings::new(
                stt,
                crate::voice::tts::provider_for(&settings),
            );
            live_settings.model = settings.stt_model.clone();
            live_settings.voice = settings.voice.clone();
            live_settings.recognition_language = if settings.recognition_language == "auto" {
                None
            } else {
                Some(settings.recognition_language.clone())
            };
            live_settings.audio_input = settings.audio_input.clone();
            live_settings.audio_output = settings.audio_output.clone();

            let session = crate::voice::live::VoiceSession::start(live_settings, |turn| {
                vec![format!(
                    "I heard: {}. This is a local live conversation.",
                    turn.transcript
                )]
            });
            println!("Listening. Press Ctrl-C to stop.");
            println!("(This CLI mode requires a configured STT model and microphone.)");
            // Block until the process is interrupted.
            std::thread::sleep(std::time::Duration::from_secs(u64::MAX));
            let _ = session;
        }
        _ => bail!("unknown {group} command `{action}`; run `luma {group} --help`"),
    }
    Ok(())
}

fn catalog_filters(values: &[String]) -> Result<(String, Option<&str>)> {
    let mut words = Vec::new();
    let mut category = None;
    let mut values = values.iter();
    while let Some(value) = values.next() {
        if value == "--category" {
            category = Some(
                values
                    .next()
                    .ok_or_else(|| anyhow::anyhow!("--category requires a name"))?
                    .as_str(),
            );
        } else {
            words.push(value.to_lowercase());
        }
    }
    Ok((words.join(" "), category))
}

fn matches_query(entry: &CatalogEntry, query: &str) -> bool {
    let text = format!(
        "{} {} {} {} {}",
        entry.id, entry.name, entry.publisher, entry.description, entry.category
    )
    .to_lowercase();
    query.split_whitespace().all(|word| text.contains(word))
}

fn find_entry<'a>(catalog: &'a Catalog, id: &str) -> Result<&'a CatalogEntry> {
    catalog
        .entries
        .iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| anyhow::anyhow!("'{id}' is not in the MCP catalog"))
}

fn print_catalog_status(catalog: &Catalog) {
    if catalog.source != crate::mcp::catalog::DEFAULT_CATALOG_URL {
        println!("Catalog: {}", catalog.source);
    }
    if let Some(warning) = &catalog.warning {
        eprintln!("{warning}");
    }
}

/// What an option connects to or runs, with inputs still as placeholders.
fn describe_option(option: &CatalogOption) -> String {
    match &option.url {
        Some(url) => format!("Connects to: {url}"),
        None => format!("Runs: {} {}", option.command, option.args.join(" ")),
    }
}

fn print_entry(entry: &CatalogEntry) {
    println!("{} ({}) by {}", entry.name, entry.id, entry.publisher);
    println!("{}", entry.description);
    println!("Docs: {} (checked {})", entry.docs_url, entry.verified_at);
    for note in &entry.notes {
        println!("Note: {note}");
    }
    for option in &entry.options {
        let state = if option.is_installable() {
            ""
        } else {
            "  [OAuth, not supported yet]"
        };
        println!("\n  --option {}  {}{state}", option.id, option.label);
        println!("    {}", describe_option(option));
        for input in &option.inputs {
            println!(
                "    --input {}=…  {}{}",
                input.key,
                input.label,
                if input.required { "" } else { " (optional)" }
            );
        }
    }
}

struct InstallRequest {
    id: String,
    option: Option<String>,
    inputs: BTreeMap<String, String>,
}

/// `--input KEY` without a value copies `KEY` from the environment, which
/// keeps secrets out of shell history.
fn parse_install(
    values: &[String],
    environment: impl Fn(&str) -> Option<String>,
) -> Result<InstallRequest> {
    const USAGE: &str = "usage: luma mcp install <id> [--option <name>] [--input KEY[=VALUE]]";
    let mut values = values.iter();
    let id = values.next().ok_or_else(|| anyhow::anyhow!(USAGE))?.clone();
    let mut request = InstallRequest {
        id,
        option: None,
        inputs: BTreeMap::new(),
    };
    while let Some(flag) = values.next() {
        let value = values.next().ok_or_else(|| anyhow::anyhow!(USAGE))?;
        match flag.as_str() {
            "--option" => request.option = Some(value.clone()),
            "--input" => {
                let (key, value) = match value.split_once('=') {
                    Some((key, value)) => (key.to_owned(), value.to_owned()),
                    None => {
                        let found = environment(value).ok_or_else(|| {
                            anyhow::anyhow!("environment variable {value} is not set")
                        })?;
                        (value.clone(), found)
                    }
                };
                request.inputs.insert(key, value);
            }
            _ => bail!(USAGE),
        }
    }
    Ok(request)
}

fn one<'a>(values: &'a [String], usage: &str) -> Result<&'a str> {
    if values.len() != 1 {
        bail!("usage: {usage}");
    }
    Ok(&values[0])
}

#[cfg(test)]
mod tests {
    use super::{handles, parse_install};

    #[test]
    fn install_inputs_can_come_from_the_environment() {
        let arguments: Vec<String> = ["linear", "--input", "TOKEN", "--input", "ORG=a=b"]
            .map(str::to_owned)
            .into();
        let request = parse_install(&arguments, |name| {
            (name == "TOKEN").then(|| "secret".into())
        })
        .unwrap();
        assert_eq!(request.inputs["TOKEN"], "secret");
        assert_eq!(request.inputs["ORG"], "a=b");
        assert!(parse_install(&arguments, |_| None).is_err());
    }

    #[test]
    fn integration_commands_are_dispatched_separately() {
        assert!(handles(&["plugins".into(), "list".into()]));
        assert!(handles(&["mcp".into(), "add".into()]));
        assert!(!handles(&["teammates".into()]));
        assert!(!handles(&["desktop-server".into()]));
    }
}
