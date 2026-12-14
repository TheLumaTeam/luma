import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";

import { theme } from "../theme";
import { KeyHints } from "./ui/KeyHints";
import { safeText } from "./ui/layout";

type ComputerStatus = "created" | "running" | "stopped" | string;
type ComputerInfo = {
  id: string;
  owner_id: string | null;
  name: string;
  status: ComputerStatus;
  workspace: string;
  options: { network_access: boolean };
};
type ProcessInfo = {
  id: string;
  running: boolean;
  exit_code: number | null;
  stdout: string;
  stderr: string;
};
type Mode = "list" | "create-name" | "directory" | "file" | "create-directory" | "confirm-remove" | "confirm-delete";

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
const asComputer = (value: unknown): ComputerInfo => {
  const record = asObject(value);
  const options = asObject(record.options);
  if (typeof record.id !== "string" || typeof record.name !== "string")
    throw new Error("Core returned an invalid computer record.");
  return {
    id: record.id,
    owner_id: typeof record.owner_id === "string" ? record.owner_id : null,
    name: record.name,
    status: typeof record.status === "string" ? record.status : "unknown",
    workspace: typeof record.workspace === "string" ? record.workspace : "",
    options: { network_access: options.network_access === true },
  };
};
const asProcesses = (value: unknown): ProcessInfo[] => Array.isArray(value)
  ? value.map((item) => {
      const record = asObject(item);
      return {
        id: typeof record.id === "string" ? record.id : "unknown",
        running: record.running === true,
        exit_code: typeof record.exit_code === "number" ? record.exit_code : null,
        stdout: typeof record.stdout === "string" ? record.stdout : "",
        stderr: typeof record.stderr === "string" ? record.stderr : "",
      };
    })
  : [];
const oneLine = (value: string, limit = 100) => {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit - 1)}…` : compact;
};
const parentPath = (path: string) => path === "." ? null : path.split("/").slice(0, -1).join("/") || ".";
const joinPath = (directory: string, name: string) => directory === "." ? name : `${directory}/${name}`;

/** Compact inline manager for persistent Luma Computers. */
export function ComputerManagementPanel({
  request,
  onOpenTerminal,
  onClose,
}: {
  request: (action: Record<string, unknown>) => Promise<unknown>;
  onOpenTerminal: (computerId: string) => void;
  onClose: () => void;
}) {
  const [computers, setComputers] = useState<ComputerInfo[]>([]);
  const [computerSelected, setComputerSelected] = useState(0);
  const [selected, setSelected] = useState(0);
  const [computer, setComputer] = useState<ComputerInfo | null>(null);
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [entries, setEntries] = useState<string[]>([]);
  const [directory, setDirectory] = useState(".");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState("");
  const [mode, setMode] = useState<Mode>("list");
  const [formValue, setFormValue] = useState("");
  const [networkAccess, setNetworkAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const requestRef = useRef(request);
  const computerSelectedRef = useRef(computerSelected);
  requestRef.current = request;
  computerSelectedRef.current = computerSelected;
  const active = computers[computerSelected] ?? null;
  const currentComputer = mode === "list" ? active : computer ?? active;
  const parent = parentPath(directory);
  const pathToDelete = selectedPath ?? (entries[selected]
    ? joinPath(directory, entries[selected].replace(/\/$/, ""))
    : null);

  const refresh = useCallback(async (targetId?: string, path = directory) => {
    setLoading(true);
    setError(null);
    try {
      const result = await requestRef.current({ action: "computers" });
      if (!Array.isArray(result)) throw new Error("Core returned an invalid computer list.");
      const next = result.map(asComputer);
      setComputers(next);
      const preferredId = targetId ?? computer?.id ?? active?.id;
      const nextIndex = preferredId ? next.findIndex((item) => item.id === preferredId) : -1;
      const index = nextIndex >= 0 ? nextIndex : Math.min(computerSelectedRef.current, Math.max(0, next.length - 1));
      setComputerSelected(index);
      const target = next[index] ?? null;
      if (!target) {
        setComputer(null); setEntries([]); setProcesses([]); setSelectedPath(null); setFileContent("");
        return;
      }
      // The `status` action starts a stopped computer. Use the list's current
      // record for status and query processes without changing its state.
      setComputer(target);
      const runningProcesses = await requestRef.current({ action: "processes", computer_id: target.id });
      setProcesses(asProcesses(runningProcesses));
      const listing = await requestRef.current({ action: "list_directory", computer_id: target.id, path });
      if (!Array.isArray(listing) || !listing.every((entry) => typeof entry === "string"))
        throw new Error("Core returned an invalid directory listing.");
      setEntries(listing);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setLoading(false); }
  }, [directory]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function perform(action: () => Promise<unknown>, success?: string, refreshAfter = true) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await action();
      if (success) setNotice(success);
      if (refreshAfter) await refresh(currentComputer?.id ?? active?.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }

  async function openEntry(entry: string) {
    if (!computer) return;
    const isDirectory = entry.endsWith("/");
    const path = joinPath(directory, isDirectory ? entry.slice(0, -1) : entry);
    if (isDirectory) {
      setDirectory(path); setSelected(0); setSelectedPath(null); setFileContent(""); setMode("directory");
      return;
    }
    await perform(async () => {
      const result = asObject(await request({ action: "read_file", computer_id: computer.id, path }));
      if (typeof result.content !== "string") throw new Error("Core returned no readable file content.");
      setSelectedPath(path); setFileContent(result.content); setMode("file");
    }, undefined, false);
  }

  async function createComputer() {
    const name = formValue.trim();
    if (!name) throw new Error("Enter a computer name.");
    const created = asComputer(await request({ action: "create", name, network_access: networkAccess }));
    setFormValue(""); setMode("list"); setNotice(`Created ${created.name}.`);
    await refresh(created.id, ".");
  }

  async function createDirectory() {
    const name = formValue.trim();
    if (!computer || !name) throw new Error("Enter a directory name.");
    if (name.includes("/") || name === "." || name === "..") throw new Error("Enter a single directory name.");
    await request({ action: "create_directory", computer_id: computer.id, path: joinPath(directory, name) });
    setFormValue(""); setMode("directory"); setSelected(0); setSelectedPath(null); setNotice("Directory created.");
    await refresh(computer.id, directory);
  }

  async function removeSelectedPath() {
    if (!currentComputer || !pathToDelete) return;
    await request({ action: "delete_path", computer_id: currentComputer.id, path: pathToDelete });
    setSelectedPath(null); setFileContent(""); setMode("directory"); setNotice("Path deleted.");
    await refresh(currentComputer.id, directory);
  }

  async function removeComputer() {
    if (!currentComputer) return;
    const removedId = currentComputer.id;
    await request({ action: "remove", computer_id: removedId });
    setComputer(null); setMode("list"); setDirectory("."); setSelectedPath(null); setFileContent("");
    setNotice("Computer removed.");
    await refresh();
  }

  async function changeStatus(action: "start" | "stop" | "restart", target = currentComputer) {
    if (!target) return;
    await perform(() => request({ action, computer_id: target.id }), `Computer ${action === "start" ? "started" : action === "stop" ? "stopped" : "restarted"}.`);
  }

  async function toggleNetwork(target = currentComputer) {
    if (!target) return;
    const enabled = !target.options.network_access;
    await perform(() => request({ action: "set_options", computer_id: target.id, network_access: enabled }), `Network access ${enabled ? "enabled" : "disabled"}.`);
  }

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      if (mode === "create-name") {
        setMode("list"); setFormValue(""); setError(null);
      } else if (mode === "create-directory" || mode === "confirm-delete") {
        setMode("directory"); setFormValue(""); setError(null);
      } else if (mode === "confirm-remove") {
        setMode("list"); setFormValue(""); setError(null);
      } else if (mode === "file") { setMode("directory"); setSelectedPath(null); setFileContent(""); }
      else if (mode === "directory") {
        if (parent) { setDirectory(parent); setSelected(0); setSelectedPath(null); }
        else setMode("list");
      } else onClose();
      return;
    }
    if (loading || busy) return;
    if (mode === "confirm-remove" || mode === "confirm-delete") {
      if (input.toLowerCase() === "y") void perform(mode === "confirm-remove" ? removeComputer : removeSelectedPath, undefined, false);
      else if (input.toLowerCase() === "n") setMode(mode === "confirm-remove" ? "list" : "directory");
      return;
    }
    if (mode === "create-name" || mode === "create-directory") {
      if (mode === "create-name" && key.ctrl && input === "w") setNetworkAccess((value) => !value);
      else if (key.return) {
        if (mode === "create-name") void perform(createComputer, undefined, false);
        else void perform(createDirectory, undefined, false);
      } else if (key.backspace || key.delete) setFormValue((value) => value.slice(0, -1));
      else if (!key.ctrl && !key.meta && input) setFormValue((value) => (value + input).slice(0, 180));
      return;
    }
    if (mode === "file") {
      if (input === "x") setMode("confirm-delete");
      else if (input === "t" && computer) onOpenTerminal(computer.id);
      return;
    }
    if (mode === "directory") {
      if (key.upArrow || input === "k") setSelected((value) => {
        const next = Math.max(0, value - 1);
        setSelectedPath(entries[next] ? joinPath(directory, entries[next].replace(/\/$/, "")) : null);
        return next;
      });
      else if (key.downArrow || input === "j") setSelected((value) => {
        const next = Math.min(entries.length - 1, value + 1);
        setSelectedPath(entries[next] ? joinPath(directory, entries[next].replace(/\/$/, "")) : null);
        return next;
      });
      else if (key.return && entries[selected]) void openEntry(entries[selected]);
      else if (input === "u" && parent && computer) { setDirectory(parent); setSelected(0); setSelectedPath(null); }
      else if (input === "n") { setFormValue(""); setMode("create-directory"); }
      else if (input === "x" && pathToDelete) setMode("confirm-delete");
      else if (input === "t" && computer) onOpenTerminal(computer.id);
      else if (input === "r" && computer) void refresh(computer.id, directory);
      return;
    }
    if (key.upArrow || input === "k") setComputerSelected((value) => Math.max(0, value - 1));
    else if (key.downArrow || input === "j") setComputerSelected((value) => Math.min(computers.length - 1, value + 1));
    else if (key.return && active) { setComputer(active); setDirectory("."); setSelected(0); setSelectedPath(null); setMode("directory"); void refresh(active.id, "."); }
    else if (input === "n") { setFormValue(""); setNetworkAccess(false); setMode("create-name"); setError(null); setNotice(null); }
    else if (input === "r") void refresh(active?.id);
    else if (input === "x" && active) {
      if (active.owner_id === "luma-code") setError("The built-in Luma Code computer cannot be removed.");
      else { setComputer(active); setMode("confirm-remove"); }
    }
    else if (input === "t" && active) onOpenTerminal(active.id);
    else if (input === "s" && active) void changeStatus(active.status === "running" ? "stop" : "start", active);
    else if (input === "R" && active) void changeStatus("restart", active);
    else if (input === "w" && active) void toggleNetwork(active);
  });

  const visibleEntries = entries.slice(Math.max(0, Math.min(selected - 4, entries.length - 10)), Math.max(0, Math.min(selected - 4, entries.length - 10)) + 10);
  const entryStart = Math.max(0, Math.min(selected - 4, entries.length - 10));
  return <Box flexDirection="column" marginTop={1}>
    <Box flexDirection="row" justifyContent="space-between">
      <Text bold color={theme.hi}>Luma Computers</Text>
      <Text color={theme.dim}>{computers.length} computers</Text>
    </Box>
    {loading ? <Text color={theme.dim}>Loading…</Text> : null}
    {error ? <Text color={theme.rem}>{safeText(oneLine(error, 180))}</Text> : null}
    {notice ? <Text color={theme.add}>{safeText(oneLine(notice, 160))}</Text> : null}

    {mode === "create-name" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>New computer name · Enter create · Esc cancel</Text>
      <Text color={theme.hi}>{safeText(formValue)}█</Text>
      <Text color={theme.dim}>Network access: {networkAccess ? "on" : "off"} · Ctrl+W to toggle</Text>
    </Box> : mode === "create-directory" ? <Box flexDirection="column" marginTop={1}>
      <Text color={theme.acc}>New directory name · Enter create · Esc cancel</Text>
      <Text color={theme.hi}>{safeText(formValue)}█</Text>
    </Box> : mode === "confirm-remove" ? <Text color={theme.rem}>Permanently remove {safeText(computer?.name ?? "computer")} and its workspace? [y/N]</Text>
        : mode === "confirm-delete" ? <Text color={theme.rem}>Delete {safeText(pathToDelete ?? "selected path")} from this computer? [y/N]</Text>
        : <>
          {mode === "list" ? <Box flexDirection="column" marginTop={1}>
            {computers.length === 0 && !loading ? <Text color={theme.dim}>No computers. Press n to create one.</Text> : null}
            {computers.map((item, index) => <Box key={item.id} flexDirection="column">
              <Text color={index === computerSelected ? theme.hi : theme.tx}>{index === computerSelected ? "❯ " : "  "}{safeText(oneLine(item.name, 42))} <Text color={item.status === "running" ? theme.add : theme.dim}>· {item.status}</Text>{item.owner_id === "luma-code" ? <Text color={theme.faint}> · built-in</Text> : null}</Text>
              <Text color={theme.faint}>    {safeText(oneLine(item.workspace, 72))} · network {item.options.network_access ? "on" : "off"}</Text>
            </Box>)}
          </Box> : mode === "file" ? <Box flexDirection="column" marginTop={1}>
            <Text color={theme.acc}>{safeText(selectedPath ?? "File")}</Text>
            {fileContent.split("\n").slice(0, 18).map((line, index) => <Text key={index} color={theme.tx}>{safeText(oneLine(line, 110))}</Text>)}
            {fileContent.split("\n").length > 18 ? <Text color={theme.faint}>… {fileContent.split("\n").length - 18} more lines</Text> : null}
          </Box> : <Box flexDirection="column" marginTop={1}>
            {computer ? <>
              <Text color={theme.hi}>{safeText(computer.name)} <Text color={computer.status === "running" ? theme.add : theme.dim}>· {computer.status}</Text></Text>
              <Text color={theme.faint}>Workspace: {safeText(computer.workspace)}</Text>
              <Text color={theme.faint}>Network: {computer.options.network_access ? "enabled" : "disabled"} · path: /{directory === "." ? "" : directory}</Text>
              {processes.length > 0 ? <Text color={theme.acc}>Processes · {processes.length}</Text> : <Text color={theme.dim}>Processes · none</Text>}
              {processes.slice(0, 3).map((process) => <Text key={process.id} color={process.running ? theme.add : theme.faint}>  {process.id.slice(0, 18)} · {process.running ? "running" : `exited ${process.exit_code ?? ""}`}</Text>)}
              <Text color={theme.acc}>Files</Text>
              {parent ? <Text color={theme.faint}>  ../</Text> : null}
              {visibleEntries.map((entry, index) => {
                const actualIndex = entryStart + index;
                const path = joinPath(directory, entry.replace(/\/$/, ""));
                return <Text key={entry} color={actualIndex === selected ? theme.hi : theme.tx}>{actualIndex === selected ? "❯ " : "  "}{entry.endsWith("/") ? "▰ " : "▤ "}{safeText(oneLine(entry, 76))}{selectedPath === path ? " · selected" : ""}</Text>;
              })}
              {entries.length === 0 ? <Text color={theme.dim}>  Empty directory</Text> : null}
            </> : <Text color={theme.dim}>Select a computer to inspect it.</Text>}
          </Box>}
        </>}

    {busy ? <Text color={theme.dim}>Working…</Text> : null}
    <Box marginTop={1}>
      <KeyHints hints={mode === "create-name" ? ["type name", "ctrl+w network", "enter create"]
        : mode === "create-directory" ? ["type name", "enter create"]
          : mode === "confirm-remove" || mode === "confirm-delete" ? ["y confirm", "n cancel"]
            : mode === "file" ? ["t terminal", "x delete file"]
              : mode === "directory" ? ["↑↓ select", "enter open", "u parent", "n mkdir", "x delete", "r refresh", "t terminal"]
                : ["↑↓ select", "enter inspect", "n create", "s start/stop", "R restart", "w network", ...(active?.owner_id === "luma-code" ? [] : ["x remove"]), "t terminal", "r refresh"]}
        close={{ label: mode === "directory" || mode === "file" ? "esc back" : "esc close", onClose: () => {
          if (mode === "file") { setMode("directory"); setSelectedPath(null); setFileContent(""); }
          else if (mode === "directory") { if (parent) { setDirectory(parent); setSelected(0); setSelectedPath(null); } else setMode("list"); }
          else onClose();
        } }} />
    </Box>
  </Box>;
}
