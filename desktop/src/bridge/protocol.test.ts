import { describe, expect, test } from "bun:test";
import { createProtocolMethods } from "./protocol";

type Message = { type: string; data?: Record<string, any> };

function fake(replies: Record<string, unknown> = {}) {
  const calls: { command: string; message?: Message }[] = [];
  const events: ((value: unknown) => void)[] = [];
  const luma = createProtocolMethods({
    call: async <T,>(command: string, args?: Record<string, unknown>) => {
      const message = args?.message as Message | undefined;
      calls.push({ command, message });
      return (message ? replies[message.type] : undefined) as T;
    },
    subscribe: <T,>(_event: string, callback: (value: T) => void) => {
      events.push(callback as (value: unknown) => void);
      return () => undefined;
    },
    workspacePath: async () => "/work",
  }) as any;
  return { luma, calls, sent: () => calls.map((c) => c.message!), emit: (v: unknown) => events.forEach((e) => e(v)) };
}

const reply = (type: string, data: Record<string, unknown>) => ({ type, data: { request_id: "r", ...data } });
const model = { provider: "openai", endpoint: "http://x", name: "m", api_key: null };

describe("protocol bridge", () => {
  test("createAgent sends the read-only default configuration", async () => {
    const f = fake();
    await f.luma.createAgent({ name: "A", kind: "specialist" }).catch(() => undefined);
    const config = f.sent()[0].data!.configuration;
    expect(config.permissions.require_approval_for_mutations).toBe(true);
    expect(config.permissions.allow_network).toBe(false);
    expect(config.permissions.allowed_tools).toContain("read_file");
    expect(config.permissions.allowed_tools).not.toContain("patch_file");
    expect(config.workspace).toBe("/work");
    expect(config.allowed_workspaces).toEqual(["/work"]);
    expect(f.sent()[0].data!.welcome).toBe(false);
  });

  test("getRuntimeEvents clamps the sequence", async () => {
    const f = fake({ events_since: reply("runtime_events", { events: [] }) });
    for (const value of [-3, Number.NaN, 4.9]) await f.luma.getRuntimeEvents("a", value);
    expect(f.sent().map((m) => m.data!.sequence)).toEqual([0, 0, 4]);
    expect(f.sent()[0].data!.limit).toBe(1000);
  });

  test("list limits and defaults match Electron", async () => {
    const f = fake();
    for (const run of [
      () => f.luma.getTasks(), () => f.luma.getMemory("agent", "a"),
      () => f.luma.addMemory("agent", "a", "x"), () => f.luma.createTask({ agentId: "a", request: "go" }),
    ]) await run().catch(() => undefined);
    const [tasks, memory, added, task] = f.sent().map((m) => m.data!);
    expect(tasks.limit).toBe(500);
    expect(tasks.agent_id).toBeNull();
    expect([memory.limit, memory.query]).toEqual([200, null]);
    expect(added.source).toBe("desktop");
    expect([task.workspace, task.conversation_id, task.title]).toEqual(["/work", null, null]);
  });

  test("saveSetupConfig sets the model after saving, saveProviderSettings does not", async () => {
    const config = { model };
    const replies = {
      save_setup_config: reply("setup_saved", {}),
      set_model: reply("model_changed", { model: "m", provider: "openai" }),
    };
    const a = fake(replies);
    await a.luma.saveSetupConfig(config);
    expect(a.sent().map((m) => m.type)).toEqual(["save_setup_config", "set_model"]);
    const b = fake(replies);
    await b.luma.saveProviderSettings(config).catch(() => undefined);
    expect(b.sent().map((m) => m.type)).not.toContain("set_model");
  });

  test("restoreChat and clearSession send the command then get_session", async () => {
    const f = fake();
    await f.luma.restoreChat("abc");
    await f.luma.clearSession();
    expect(f.calls.every((c) => c.command === "core_send")).toBe(true);
    expect(f.sent().map((m) => m.data?.text ?? m.type)).toEqual(["/restore abc", "get_session", "/clear", "get_session"]);
  });

  test("invalid input is rejected without calling Rust", async () => {
    const f = fake();
    await expect(f.luma.getModels("nope")).rejects.toThrow("Invalid provider payload.");
    await expect(f.luma.answerQuestion("q", "  ")).rejects.toThrow("A question ID and non-empty answer are required.");
    await expect(f.luma.saveSetupConfig({})).rejects.toThrow("Invalid setup configuration payload.");
    await expect(f.luma.setSessionModel({ provider: "openai" })).rejects.toThrow("Invalid session model configuration.");
    expect(f.calls).toEqual([]);
  });

  test("a malformed reply rejects", async () => {
    const f = fake({ agents_list: { type: "agents", data: { request_id: "r", agents: "no" } } });
    await expect(f.luma.getAgents()).rejects.toThrow();
  });

  test("a malformed event is reported and later events still arrive", () => {
    const f = fake();
    const seen: any[] = [];
    f.luma.onEvent((event: unknown) => seen.push(event));
    f.emit({ type: "ready", data: {} });
    f.emit({ type: "ready", data: { version: 4 } });
    expect(seen.map((e) => e.type)).toEqual(["error", "ready"]);
  });

  test("every protocol method of the Electron preload is covered", async () => {
    const preload = await Bun.file(new URL("../preload.ts", import.meta.url)).text();
    const main = await Bun.file(new URL("../main.ts", import.meta.url)).text();
    const { luma } = fake();
    const missing: string[] = [];
    for (const [, name, channel] of preload.matchAll(/^\s{2}(\w+):[^\n]*?(?:\n\s+)?invoke\("(luma:[\w-]+)"/gm)) {
      const start = main.indexOf(`"${channel}"`);
      const body = main.slice(start, main.indexOf("handleIpc(", start + 10));
      if (name !== "computerRequest" && /requestLuma|sendToLuma|browserRequest/.test(body) && !(name in luma)) missing.push(name);
    }
    expect(missing).toEqual([]);
  });
  test("live voice session requests and push events", async () => {
    const f = fake({
      voice_session_start: reply("voice_session_started", { session: "vs_r" }),
      voice_session_stop: reply("voice_session_stopped", { session: "vs_r" }),
    });
    expect(await f.luma.startVoiceSession(null, "helper")).toBe("vs_r");
    await f.luma.muteVoiceSession("vs_r", true);
    await f.luma.interruptVoiceSession("vs_r");
    expect(await f.luma.stopVoiceSession("vs_r")).toEqual({ ok: true });
    expect(f.sent().map((m) => m.type)).toEqual(["voice_session_start", "voice_session_mute", "voice_session_interrupt", "voice_session_stop"]);
    expect(f.sent()[0].data).toMatchObject({ config: null, agent: "helper" });
    expect(f.sent()[1].data).toMatchObject({ session: "vs_r", muted: true });

    const seen: any[] = [];
    f.luma.onEvent((event: unknown) => seen.push(event));
    f.emit({ type: "voice_turn", data: { session: "vs_r", turn: { role: "user", text: "hi" } } });
    f.emit({ type: "voice_session_status", data: { session: "vs_r", status: { phase: "listening", muted: false, activity: 12, message: null } } });
    expect(seen.map((e) => e.type)).toEqual(["voice_turn", "voice_session_status"]);
  });
  test("voice downloads list, start and cancel", async () => {
    const f = fake({
      voice_downloads: reply("voice_downloads", { items: [] }),
      voice_download_start: reply("voice_download_started", { id: "whisper-base.en" }),
    });
    expect(await f.luma.getVoiceDownloads()).toEqual([]);
    await f.luma.startVoiceDownload("whisper-base.en");
    await f.luma.cancelVoiceDownload("whisper-base.en");
    expect(f.sent().map((m) => m.type)).toEqual(["voice_downloads", "voice_download_start", "voice_download_cancel"]);
    expect(f.sent()[1].data).toMatchObject({ id: "whisper-base.en" });
  });
});
