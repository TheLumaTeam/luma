import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceSessionStatus, VoiceTurn } from "../../../../shared/protocol";

const messageOf = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/**
 * One live voice conversation. Core owns the microphone, recognition and
 * speech; this hook starts and stops a session and mirrors its status and
 * transcript. The saved voice preferences are used as-is.
 */
export function useVoiceConversation(agent: string | null = null) {
  const [session, setSession] = useState<string | null>(null);
  const [status, setStatus] = useState<VoiceSessionStatus | null>(null);
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const sessionRef = useRef<string | null>(null);
  sessionRef.current = session;

  useEffect(() => window.luma.onEvent((event) => {
    if (event.type === "voice_session_status" && event.data.session === sessionRef.current) {
      setStatus(event.data.status);
      if (event.data.status.phase === "error" && event.data.status.message) setError(event.data.status.message);
    } else if (event.type === "voice_turn" && event.data.session === sessionRef.current) {
      setTurns((current) => [...current.slice(-19), event.data.turn]);
    }
  }), []);

  // A conversation belongs to this window: end it when the composer goes away.
  useEffect(() => () => {
    const active = sessionRef.current;
    if (active) void Promise.resolve(window.luma.stopVoiceSession(active)).catch(() => undefined);
  }, []);

  const start = useCallback(async () => {
    if (sessionRef.current) return;
    setError("");
    setStarting(true);
    setTurns([]);
    setStatus(null);
    try {
      setSession(await window.luma.startVoiceSession(null, agent));
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setStarting(false);
    }
  }, [agent]);

  const stop = useCallback(async () => {
    const active = sessionRef.current;
    if (!active) return;
    setSession(null);
    setStatus(null);
    try {
      await window.luma.stopVoiceSession(active);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }, []);

  const toggleMute = useCallback(() => {
    const active = sessionRef.current;
    if (active && status) void window.luma.muteVoiceSession(active, !status.muted);
  }, [status]);

  const interrupt = useCallback(() => {
    const active = sessionRef.current;
    if (active) void window.luma.interruptVoiceSession(active);
  }, []);

  const dismiss = useCallback(() => { setError(""); if (!sessionRef.current) setTurns([]); }, []);

  return { active: session !== null, starting, status, turns, error, start, stop, toggleMute, interrupt, dismiss };
}

export type VoiceConversation = ReturnType<typeof useVoiceConversation>;
