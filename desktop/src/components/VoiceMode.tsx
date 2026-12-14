import { useEffect, useRef } from "react";
import type { VoiceConversation } from "../renderer/hooks/useVoiceConversation";

const PHASE_LABELS = {
  idle: "Ready",
  listening: "Listening…",
  transcribing: "Transcribing…",
  thinking: "Thinking…",
  speaking: "Speaking…",
  error: "Something went wrong",
} as const;

/** The Luma voice mark: seven rounded bars that rise to a peak and fall away. */
export function VoiceIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden>
      <path
        d="M12 53 Q12 64 12 75 M29 35 Q29 64 29 93 M46 19 Q46 64 46 109 M64 9 Q64 64 64 119 M82 19 Q82 64 82 109 M99 35 Q99 64 99 93 M116 53 Q116 64 116 75"
        fill="none"
        stroke="currentColor"
        strokeWidth="9"
        strokeLinecap="round"
      />
    </svg>
  );
}

const STATE_LABELS = {
  idle: "Ready",
  listening: "Listening",
  transcribing: "Transcribing",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Something went wrong",
} as const;

function MicIcon({ off }: { off: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

/** A live voice conversation, shown above the prompt bar: level orb, one caption, three round controls. */
export function VoiceStrip({ voice, onOpenVoiceSettings }: { voice: VoiceConversation; onOpenVoiceSettings: () => void }) {
  const { active, starting, status, muted, turns, error } = voice;
  if (!active && !starting && !error && turns.length === 0) return null;
  const phase = status?.phase ?? "idle";
  const state = starting ? "starting" : !active ? "ended" : muted ? "muted" : phase;
  const label = starting ? "Starting voice mode" : !active ? "Voice mode ended" : muted ? "Muted" : STATE_LABELS[phase];
  const level = active && !muted ? Math.max(0, Math.min(100, status?.activity ?? 0)) / 100 : 0;
  const listRef = useRef<HTMLOListElement>(null);
  const waiting = active && !muted && (phase === "transcribing" || phase === "thinking");
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [turns.length, waiting]);

  return (
    <section className="luma-voice-strip" data-state={state} aria-label="Voice mode">
      <div className="luma-voice-head">
      <div className="luma-voice-orb" aria-hidden style={{ "--voice-level": level } as React.CSSProperties}>
        <i /><i /><i /><i /><i />
      </div>
      <div className="luma-voice-body">
        <span role="status" aria-live="polite" className="luma-voice-state">{label}</span>
        {error && <p role="alert" className="luma-voice-error">{error} <button type="button" onClick={onOpenVoiceSettings}>Voice settings</button></p>}
      </div>
      <div className="luma-voice-actions">
        {active && <button type="button" className="luma-voice-button" data-on={muted || undefined} aria-pressed={muted} aria-label={muted ? "Unmute microphone" : "Mute microphone"} title={muted ? "Unmute" : "Mute"} onClick={voice.toggleMute}><MicIcon off={muted} /></button>}
        {active && phase === "speaking" && <button type="button" className="luma-voice-button" aria-label="Stop speaking" title="Stop speaking" onClick={voice.interrupt}><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden><rect x="6" y="6" width="12" height="12" rx="2" /></svg></button>}
        {active && <button type="button" className="luma-voice-button is-end" aria-label="End voice mode" title="End voice mode" onClick={() => void voice.stop()}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg></button>}
        {!active && !starting && <button type="button" className="luma-voice-dismiss" onClick={voice.dismiss}>Dismiss</button>}
      </div>
      </div>
      {(turns.length > 0 || waiting) && <ol ref={listRef} className="luma-voice-bubbles" aria-label="Voice conversation">
        {turns.map((turn, index) => <li key={`${index}-${turn.role}`} className="luma-voice-bubble" data-role={turn.role}>{turn.text}</li>)}
        {waiting && <li className="luma-voice-bubble is-pending" data-role="assistant" aria-label="Luma is preparing a reply"><i /><i /><i /></li>}
      </ol>}
    </section>
  );
}
