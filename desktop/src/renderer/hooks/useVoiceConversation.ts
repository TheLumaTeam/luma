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
  // Mute shows at once; Core confirms with the next status.
  const [mutedNow, setMutedNow] = useState<boolean | null>(null);
  const sessionRef = useRef<string | null>(null);
  sessionRef.current = session;

  useEffect(() => window.luma.onEvent((event) => {
    if (event.type === "voice_session_status" && event.data.session === sessionRef.current) {
      setStatus(event.data.status);
      setMutedNow(null);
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
    setMutedNow(null);
    try {
      await window.luma.stopVoiceSession(active);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }, []);

  const muted = mutedNow ?? status?.muted ?? false;
  const toggleMute = useCallback(() => {
    const active = sessionRef.current;
    if (!active) return;
    const next = !muted;
    setMutedNow(next);
    void Promise.resolve(window.luma.muteVoiceSession(active, next)).catch((reason: unknown) => { setMutedNow(null); setError(messageOf(reason)); });
  }, [muted]);

  const interrupt = useCallback(() => {
    const active = sessionRef.current;
    if (active) void window.luma.interruptVoiceSession(active);
  }, []);

  const dismiss = useCallback(() => { setError(""); if (!sessionRef.current) setTurns([]); }, []);

  return { active: session !== null, starting, status, muted, turns, error, start, stop, toggleMute, interrupt, dismiss };
}

export type VoiceConversation = ReturnType<typeof useVoiceConversation>;
