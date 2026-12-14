import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { sessionClient } from "../session";
import type { ClientMessage, ServerEvent } from "../protocol";
import type {
  McpCatalogEntry,
  McpCatalogInput,
  McpCatalogOption,
  McpServerConfig,
  PluginEntry,
} from "../../../shared/protocol";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

type CorrelatedEvent<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;

function request<T extends ServerEvent["type"]>(
  message: ClientMessage,
  expected: T,
): Promise<CorrelatedEvent<T>> {
  const data = "data" in message ? message.data : null;
  const requestId = data && "request_id" in data ? data.request_id : null;
  if (!requestId) return Promise.reject(new Error("This request has no correlation ID."));

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      callback();
    };
    const unsubscribe = sessionClient.subscribe((event) => {
      if (event.type === "error" && event.data.request_id === requestId) {
        finish(() => reject(new Error(event.data.message)));
      } else if (
        event.type === expected &&
        "request_id" in event.data &&
        event.data.request_id === requestId
      ) {
        finish(() => resolve(event as CorrelatedEvent<T>));
      }
    });
    const timeout = setTimeout(
      () => finish(() => reject(new Error(`Core did not answer ${expected} in time.`))),
      12_000,
    );
    try {
      sessionClient.send(message);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

const requestId = () => crypto.randomUUID();
const oneLine = (value: string, limit = 180) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

type FormField = { key: string; label: string; secret?: boolean; required?: boolean; value?: string };
type Stage =
  | "list"
  | "catalog"
  | "catalog-options"
  | "catalog-inputs"
  | "add-kind"
  | "add-stdio"
  | "add-http"
  | "plugin-install"
  | "confirm";

/** Inline manager for MCP servers and native Luma plugins. */
export function ExtensionsManagementPanel({
  section,
  onClose,
}: {
  section: "mcp" | "plugins";
  onClose: () => void;
}) {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [plugins, setPlugins] = useState<PluginEntry[]>([]);
  const [catalog, setCatalog] = useState<McpCatalogEntry[]>([]);
  const [stage, setStage] = useState<Stage>("list");
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fields, setFields] = useState<FormField[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [fieldIndex, setFieldIndex] = useState(0);
  const [entry, setEntry] = useState<McpCatalogEntry | null>(null);
  const [option, setOption] = useState<McpCatalogOption | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; label: string } | null>(null);
  const alive = useRef(true);

  const rows = section === "mcp" ? servers : plugins;
  const active = rows[selected];
  const rowStart = Math.min(Math.max(0, selected - 4), Math.max(0, rows.length - 9));
  const installableEntries = useMemo(
    () => catalog.filter((item) => item.options.some((candidate) => candidate.auth !== "oauth")),
    [catalog],
  );
  const installableOptions = entry?.options.filter((candidate) => candidate.auth !== "oauth") ?? [];
  const activeField = fields[fieldIndex];

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      if (section === "mcp") {
        const event = await request({ type: "mcp_list", data: { request_id: requestId() } }, "mcp_servers");
        if (alive.current) setServers(event.data.servers);
      } else {
        const event = await request({ type: "plugins_list", data: { request_id: requestId() } }, "plugins");
        if (alive.current) setPlugins(event.data.plugins);
      }
      if (alive.current) setSelected(0);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    setStage("list");
    void refresh();
    return () => { alive.current = false; };
    // The host mounts one section at a time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  async function perform(action: () => Promise<void>, success?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (alive.current && success) setNotice(success);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function toggleSelected() {
    if (!active || busy) return;
    await perform(async () => {
      if (section === "mcp") {
        const server = active as McpServerConfig;
        await request({ type: "mcp_set_enabled", data: { request_id: requestId(), id: server.id, enabled: !server.enabled } }, "mcp_saved");
      } else {
        const [record] = active as PluginEntry;
        await request({ type: "plugin_set_enabled", data: { request_id: requestId(), id: record.id, enabled: !record.enabled } }, "plugin_saved");
      }
      await refresh();
    }, "Extension state updated.");
  }

  function askRemove() {
    if (!active) return;
    const id = section === "mcp" ? (active as McpServerConfig).id : (active as PluginEntry)[0].id;
    setConfirmTarget({ id, label: id });
    setStage("confirm");
  }

  async function removeConfirmed() {
    if (!confirmTarget) return;
    const target = confirmTarget;
    await perform(async () => {
      if (section === "mcp") {
        await request({ type: "mcp_remove", data: { request_id: requestId(), id: target.id } }, "mcp_deleted");
      } else {
        await request({ type: "plugin_uninstall", data: { request_id: requestId(), id: target.id } }, "plugin_deleted");
      }
      setConfirmTarget(null);
      setStage("list");
      await refresh();
    }, `${target.id} removed.`);
  }

  async function browseCatalog() {
    await perform(async () => {
      const event = await request({ type: "mcp_catalog", data: { request_id: requestId() } }, "mcp_catalog_result");
      setCatalog(event.data.entries);
      setSelected(0);
      setStage("catalog");
      if (event.data.warning) setNotice(oneLine(event.data.warning));
    });
  }

  function chooseCatalogEntry() {
    const chosen = installableEntries[selected];
    if (!chosen) return;
    setEntry(chosen);
    setSelected(0);
    setStage("catalog-options");
  }

  function chooseCatalogOption() {
    const chosen = installableOptions[selected];
    if (!chosen || !entry) return;
    setOption(chosen);
    const inputFields = (chosen.inputs ?? []).map((input: McpCatalogInput) => ({
      key: input.key,
      label: input.label,
      secret: input.secret,
      required: input.required,
      value: input.default ?? "",
    }));
    setFields(inputFields);
    setValues(Object.fromEntries(inputFields.map((field) => [field.key, field.value ?? ""])));
    setFieldIndex(0);
    if (inputFields.length) setStage("catalog-inputs");
    else void installCatalogOption(chosen, {});
  }

  async function installCatalogOption(chosen: McpCatalogOption, inputs: Record<string, string>) {
    if (!entry) return;
    await perform(async () => {
      await request({ type: "mcp_catalog_install", data: { request_id: requestId(), entry_id: entry.id, option_id: chosen.id, inputs } }, "mcp_saved");
      setStage("list");
      setEntry(null);
      setOption(null);
      setFields([]);
      setValues({});
      await refresh();
    }, `${entry.name} installed disabled. Enable it from the list when ready.`);
  }

  function beginAdd(kind: "stdio" | "http") {
    const nextFields: FormField[] = kind === "stdio"
      ? [{ key: "id", label: "Server ID", required: true }, { key: "command", label: "Command", required: true }, { key: "args", label: "Arguments (space-separated)" }]
      : [{ key: "id", label: "Server ID", required: true }, { key: "url", label: "HTTPS URL", required: true }];
    setFields(nextFields);
    setValues({});
    setFieldIndex(0);
    setStage(kind === "stdio" ? "add-stdio" : "add-http");
  }

  async function submitAdd() {
    const id = (values.id ?? "").trim();
    if (!id) { setError("Server ID is required."); return; }
    await perform(async () => {
      if (stage === "add-stdio") {
        const command = (values.command ?? "").trim();
        if (!command) throw new Error("Command is required.");
        await request({ type: "mcp_add_stdio", data: { request_id: requestId(), id, command, args: (values.args ?? "").trim().split(/\s+/).filter(Boolean), env: {} } }, "mcp_saved");
      } else {
        const url = (values.url ?? "").trim();
        if (!url.startsWith("https://")) throw new Error("Use an HTTPS URL.");
        await request({ type: "mcp_add_http", data: { request_id: requestId(), id, url, headers: {} } }, "mcp_saved");
      }
      setStage("list");
      setFields([]);
      setValues({});
      await refresh();
    }, "MCP server added disabled.");
  }

  function beginPluginInstall() {
    setFields([{ key: "path", label: "Local plugin package path", required: true }]);
    setValues({});
    setFieldIndex(0);
    setStage("plugin-install");
  }

  async function submitPluginInstall() {
    const path = (values.path ?? "").trim();
    if (!path) { setError("Plugin package path is required."); return; }
    await perform(async () => {
      await request({ type: "plugin_install", data: { request_id: requestId(), path } }, "plugin_saved");
      setStage("list");
      setFields([]);
      setValues({});
      await refresh();
    }, "Plugin installed disabled.");
  }

  function submitCatalogInputs() {
    if (!option) return;
    const missing = fields.find((field) => field.required && !(values[field.key] ?? "").trim());
    if (missing) { setError(`${missing.label} is required.`); setFieldIndex(fields.indexOf(missing)); return; }
    void installCatalogOption(option, values);
  }

  function cancelStage() {
    if (stage === "catalog-inputs") { setStage("catalog-options"); setValues({}); }
    else if (stage === "catalog-options") { setStage("catalog"); setEntry(null); }
    else if (stage === "catalog" || stage === "add-kind" || stage === "plugin-install" || stage === "add-stdio" || stage === "add-http") setStage("list");
    else if (stage === "confirm") { setConfirmTarget(null); setStage("list"); }
    else onClose();
    setError(null);
    setNotice(null);
    setSelected(0);
  }

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) { cancelStage(); return; }
    if (loading || busy) return;

    if (stage === "confirm") {
      if (input.toLowerCase() === "y" || key.return) void removeConfirmed();
      else if (input.toLowerCase() === "n") cancelStage();
      return;
    }

    if (["catalog-inputs", "add-stdio", "add-http", "plugin-install"].includes(stage)) {
      if (key.tab && fields.length) setFieldIndex((value) => (value + 1) % fields.length);
      else if (key.return) {
        if (stage === "catalog-inputs") {
          if (fieldIndex < fields.length - 1) setFieldIndex((value) => value + 1);
          else submitCatalogInputs();
        } else if (fieldIndex < fields.length - 1) setFieldIndex((value) => value + 1);
        else if (stage === "plugin-install") void submitPluginInstall();
        else void submitAdd();
      } else if (key.backspace || key.delete) {
        if (activeField) setValues((current) => ({ ...current, [activeField.key]: (current[activeField.key] ?? "").slice(0, -1) }));
      } else if (!key.ctrl && !key.meta && input) {
        if (activeField) setValues((current) => ({ ...current, [activeField.key]: `${current[activeField.key] ?? ""}${input}` }));
      }
      return;
    }

    if (stage === "list") {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(Math.max(0, rows.length - 1), value + 1));
      else if (input === "r") void refresh();
      else if (input === "t" || key.return) void toggleSelected();
      else if (input === "x") askRemove();
      else if (section === "mcp" && input === "c") void browseCatalog();
      else if (section === "mcp" && input === "a") setStage("add-kind");
      else if (section === "plugins" && input === "i") beginPluginInstall();
      return;
    }

    if (stage === "catalog") {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(Math.max(0, installableEntries.length - 1), value + 1));
      else if (key.return) chooseCatalogEntry();
      else if (input === "r") void browseCatalog();
      return;
    }
    if (stage === "catalog-options") {
      if (key.upArrow) setSelected((value) => Math.max(0, value - 1));
      else if (key.downArrow) setSelected((value) => Math.min(Math.max(0, installableOptions.length - 1), value + 1));
      else if (key.return) chooseCatalogOption();
      return;
    }
    if (stage === "add-kind") {
      if (input === "s" || key.return) beginAdd("stdio");
      else if (input === "h") beginAdd("http");
    }
  });

  const title = section === "mcp" ? "MCP servers" : "Native plugins";
  const formStage = ["catalog-inputs", "add-stdio", "add-http", "plugin-install"].includes(stage);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={theme.hi}>{title}</Text>
        <Text color={theme.dim}>{loading ? "Loading…" : busy ? "Working…" : ""}</Text>
      </Box>
      {error ? <Text color={theme.rem}>{safeText(oneLine(error))}</Text> : null}
      {notice ? <Text color={theme.add}>{safeText(oneLine(notice))}</Text> : null}

      {stage === "list" ? (
        <Box flexDirection="column" marginTop={1}>
          {rows.length === 0 ? <Text color={theme.dim}>{section === "mcp" ? "No MCP servers configured." : "No native plugins installed."}</Text> : rows.slice(rowStart, rowStart + 9).map((row, offset) => {
            const index = rowStart + offset;
            const enabled = section === "mcp" ? (row as McpServerConfig).enabled : (row as PluginEntry)[0].enabled;
            const id = section === "mcp" ? (row as McpServerConfig).id : (row as PluginEntry)[0].id;
            // Do not surface MCP URLs, command arguments, headers, or env values:
            // any of those may contain credentials or other stored secrets.
            const description = section === "mcp"
              ? `${(row as McpServerConfig).transport.toUpperCase()} transport`
              : (row as PluginEntry)[1].name;
            return <Text key={id} color={index === selected ? theme.hi : theme.tx} backgroundColor={index === selected ? theme.sel : undefined}>
              {index === selected ? "❯ " : "  "}<Text color={enabled ? theme.add : theme.dim}>{enabled ? "●" : "○"}</Text> {safeText(oneLine(id, 32))} <Text color={theme.faint}>· {safeText(oneLine(description, 52))}</Text>
            </Text>;
          })}
        </Box>
      ) : null}

      {stage === "catalog" ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>MCP catalog · choose a server</Text>
        {installableEntries.length === 0 ? <Text color={theme.dim}>No installable catalog entries available.</Text> : installableEntries.slice(0, 10).map((item, index) => <Text key={item.id} color={index === selected ? theme.hi : theme.tx} backgroundColor={index === selected ? theme.sel : undefined}>{index === selected ? "❯ " : "  "}{safeText(oneLine(item.name, 36))} <Text color={theme.faint}>· {safeText(oneLine(item.publisher, 24))}</Text></Text>)}
        {catalog.length > installableEntries.length ? <Text color={theme.faint}>OAuth-only entries are hidden (not supported).</Text> : null}
      </Box> : null}

      {stage === "catalog-options" && entry ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>{safeText(oneLine(entry.name))} · choose install option</Text>
        {installableOptions.map((item, index) => <Text key={item.id} color={index === selected ? theme.hi : theme.tx} backgroundColor={index === selected ? theme.sel : undefined}>{index === selected ? "❯ " : "  "}{safeText(oneLine(item.label, 64))} <Text color={theme.faint}>· {item.transport}</Text></Text>)}
      </Box> : null}

      {stage === "add-kind" ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>Add MCP server</Text>
        <Text color={theme.tx}>s · stdio command + arguments</Text>
        <Text color={theme.tx}>h · HTTP endpoint (HTTPS)</Text>
      </Box> : null}

      {formStage ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.acc}>{stage === "catalog-inputs" ? `${entry?.name ?? "Catalog"} · configuration` : stage === "plugin-install" ? "Install local plugin" : stage === "add-stdio" ? "Add stdio server" : "Add HTTP server"}</Text>
        {fields.map((field, index) => {
          const current = values[field.key] ?? "";
          const shown = field.secret ? "•".repeat(Math.min(current.length, 32)) : current;
          return <Text key={field.key} color={index === fieldIndex ? theme.hi : theme.tx} backgroundColor={index === fieldIndex ? theme.sel : undefined}>
            {index === fieldIndex ? "❯ " : "  "}{safeText(field.label)}{field.required ? " *" : ""}: {safeText(oneLine(shown, 72))}{index === fieldIndex ? "█" : ""}
          </Text>;
        })}
        <Text color={theme.faint}>Tab / Enter moves fields · Enter on last field submits · secret values stay masked</Text>
      </Box> : null}

      {stage === "confirm" && confirmTarget ? <Box flexDirection="column" marginTop={1}>
        <Text color={theme.rem}>Remove {safeText(confirmTarget.label)}?</Text>
        <Text color={theme.dim}>This cannot be undone. Press y to confirm or n / Esc to cancel.</Text>
      </Box> : null}

      <Box marginTop={1}>
        <KeyHints hints={
          stage === "list" ? ["↑↓ select", "enter/t toggle", "x remove", section === "mcp" ? "c catalog" : "i install", ...(section === "mcp" ? ["a add"] : []), "r refresh"] :
          stage === "confirm" ? ["y confirm", "n cancel"] :
          stage === "catalog" || stage === "catalog-options" ? ["↑↓ select", "enter choose", "esc back"] :
          stage === "add-kind" ? ["s stdio", "h http"] :
          formStage ? ["tab/enter next", "enter submit", "esc cancel"] : ["esc back"]
        } close={{ label: stage === "list" ? "esc close" : "esc back", onClose: cancelStage }} />
      </Box>
    </Box>
  );
}
