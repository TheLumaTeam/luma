import { Box, Text, useInput } from "ink";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { theme } from "../theme";
import { safeText } from "./ui/layout";
import { KeyHints } from "./ui/KeyHints";

type PageFile = { path: string; name: string; size: number; modified: number };
type Node = { type: "folder"; name: string; path: string; children: Node[] } | { type: "file"; name: string; path: string };

function cacheDirectory() {
  if (process.env.LUMA_CACHE_DIR?.trim()) return path.resolve(process.env.LUMA_CACHE_DIR);
  const base = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Caches")
    : process.platform === "win32"
      ? (process.env.LOCALAPPDATA && path.isAbsolute(process.env.LOCALAPPDATA) ? process.env.LOCALAPPDATA : path.join(os.homedir(), "AppData", "Local"))
      : (process.env.XDG_CACHE_HOME && path.isAbsolute(process.env.XDG_CACHE_HOME) ? process.env.XDG_CACHE_HOME : path.join(os.homedir(), ".cache"));
  return path.join(base, "luma");
}

async function collectPages(directory: string, relative = "", depth = 0): Promise<PageFile[]> {
  if (depth > 8) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const pages: PageFile[] = [];
  for (const entry of entries.slice(0, 2000)) {
    if (entry.name === ".DS_Store" || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue;
    const rel = relative ? path.posix.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) pages.push(...await collectPages(path.join(directory, entry.name), rel, depth + 1));
    else if (entry.isFile() && /^pages\//i.test(rel) && /\.html?$/i.test(entry.name)) {
      const info = await stat(path.join(directory, rel));
      pages.push({ path: rel, name: entry.name, size: info.size, modified: info.mtimeMs });
    }
  }
  return pages;
}

/** Browse cached HTML pages and inspect their source in the terminal. */
export function PagesManagementPanel({ onClose }: { onClose: () => void }) {
  const [files, setFiles] = useState<PageFile[]>([]);
  const [selected, setSelected] = useState(0);
  const [source, setSource] = useState("");
  const [mode, setMode] = useState<"list" | "source">("list");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const page = files[selected];
  const lines = useMemo(() => source.split("\n"), [source]);
  const root = cacheDirectory();

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      await import("node:fs/promises").then(({ mkdir }) => mkdir(root, { recursive: true }));
      const next = await collectPages(root);
      if (alive.current) {
        setFiles(next);
        setSelected((current) => Math.min(current, Math.max(0, next.length - 1)));
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  async function openSource(file = page) {
    if (!file) return;
    try {
      const canonicalRoot = await realpath(root);
      const target = path.resolve(root, file.path);
      if (!target.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error("Invalid cache path.");
      const canonicalTarget = await realpath(target);
      if (!canonicalTarget.startsWith(`${canonicalRoot}${path.sep}`)) throw new Error("Cache symlinks cannot access files outside the Luma cache.");
      const info = await stat(canonicalTarget);
      if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error("Only HTML files up to 2 MiB can be opened.");
      const content = await readFile(canonicalTarget);
      if (content.includes(0)) throw new Error("This cache file is binary.");
      if (alive.current) { setSource(content.toString("utf8")); setOffset(0); setMode("source"); setError(null); }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
    // The panel owns its cache root for its lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) { if (mode === "source") setMode("list"); else onClose(); return; }
    if (loading) return;
    if (mode === "source") {
      if (key.upArrow || input === "k") setOffset((value) => Math.max(0, value - 12));
      else if (key.downArrow || input === "j") setOffset((value) => Math.min(Math.max(0, lines.length - 1), value + 12));
      else if (input === "r") void openSource();
      return;
    }
    if (key.upArrow || input === "k") setSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow || input === "j") setSelected((value) => Math.min(files.length - 1, value + 1));
    else if (key.return && page) void openSource();
    else if (input === "r") void refresh();
  });

  const visible = lines.slice(offset, offset + 18);
  return <Box flexDirection="column" marginTop={1}>
    <Box justifyContent="space-between"><Text bold color={theme.hi}>Pages{mode === "source" && page ? ` · ${safeText(page.name)}` : " · Cache"}</Text><Text color={theme.dim}>{loading ? "Loading…" : `${files.length} HTML ${files.length === 1 ? "page" : "pages"}`}</Text></Box>
    <Text color={theme.faint}>{safeText(path.join(root, "pages"))}</Text>
    {error ? <Text color={theme.rem}>{safeText(error.slice(0, 220))}</Text> : null}
    {mode === "list" ? <Box flexDirection="column" marginTop={1}>
      {files.length === 0 && !loading ? <Text color={theme.dim}>No cached HTML pages. Save a page under pages/ in the Luma cache.</Text> : null}
      {files.slice(Math.max(0, selected - 5), Math.max(0, selected - 5) + 11).map((file, index) => {
        const actual = Math.max(0, selected - 5) + index;
        return <Text key={file.path} color={actual === selected ? theme.hi : theme.tx} backgroundColor={actual === selected ? theme.sel : undefined}>
          {actual === selected ? "❯ " : "  "}{safeText(file.path)} <Text color={theme.faint}>· {Math.ceil(file.size / 1024)} KB</Text>
        </Text>;
      })}
      {page ? <Text color={theme.faint}>Modified {new Date(page.modified).toLocaleString()}</Text> : null}
    </Box> : <Box flexDirection="column" marginTop={1}>
      <Text color={theme.dim}>Source · lines {offset + 1}–{Math.min(lines.length, offset + visible.length)} of {lines.length}</Text>
      {visible.map((line, index) => <Text key={offset + index} color={theme.tx}>{String(offset + index + 1).padStart(4)} {safeText(line.slice(0, 220))}</Text>)}
      {lines.length > 18 ? <Text color={theme.faint}>Use ↑/↓ or j/k to scroll source.</Text> : null}
    </Box>}
    <KeyHints hints={mode === "source" ? ["↑↓ scroll", "r reload", "esc list"] : ["↑↓ select", "enter view source", "r refresh"]} close={{ label: "esc close", onClose }} />
  </Box>;
}
