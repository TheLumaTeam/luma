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

/** Status, transcript and controls for a live voice conversation, shown above the prompt bar. */
export function VoiceStrip({ voice, onOpenVoiceSettings }: { voice: VoiceConversation; onOpenVoiceSettings: () => void }) {
  const { active, starting, status, turns, error } = voice;
  if (!active && !starting && !error && turns.length === 0) return null;
  const phase = status?.phase ?? "idle";
  const recent = turns.slice(-2);

  return (
    <div className="mx-auto mb-2 flex max-w-[860px] flex-col gap-1.5 rounded-lg border border-[var(--luma-border)] bg-[var(--luma-surface-raised)] px-3 py-2 text-[12.5px]" aria-label="Voice mode">
      <div className="flex items-center gap-2">
        <span role="status" aria-live="polite" className="font-medium text-[var(--luma-text)]">
          {starting ? "Starting voice mode…" : active ? PHASE_LABELS[phase] : "Voice mode ended"}
        </span>
        {active && <div aria-hidden className="h-1 flex-1 overflow-hidden rounded bg-[var(--luma-border)]"><div className="h-full bg-[var(--luma-accent)] transition-[width] duration-100" style={{ width: `${Math.max(0, Math.min(100, status?.activity ?? 0))}%` }} /></div>}
        {!active && <span className="flex-1" />}
        {active && <button type="button" className="luma-inspector-action is-ghost" aria-pressed={status?.muted ?? false} onClick={voice.toggleMute}>{status?.muted ? "Unmute" : "Mute"}</button>}
        {active && phase === "speaking" && <button type="button" className="luma-inspector-action is-ghost" onClick={voice.interrupt}>Interrupt</button>}
        {!active && !starting && <button type="button" className="luma-inspector-action is-ghost" onClick={voice.dismiss}>Dismiss</button>}
      </div>
      {recent.length > 0 && <ol className="flex flex-col gap-0.5 text-[var(--luma-text-secondary)]" aria-label="Voice transcript">
        {recent.map((turn, index) => <li key={`${turns.length}-${index}`}><strong>{turn.role === "user" ? "You" : "Luma"}:</strong> {turn.text}</li>)}
      </ol>}
      {error && <p role="alert" className="flex items-center gap-2 text-[var(--luma-danger)]">
        <span className="flex-1">{error}</span>
        <button type="button" className="luma-inspector-action is-ghost" onClick={onOpenVoiceSettings}>Voice settings</button>
      </p>}
    </div>
  );
}
