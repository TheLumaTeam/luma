import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { splitIntoBubbles } from "../utils/bubbles";

/** How many bubbles of each reply have been shown, so a remount doesn't replay them. */
const revealed = new Map<string, number>();

function prefersReducedMotion() {
  return document.documentElement.dataset.reducedMotion === "true"
    || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Roughly how long a person takes to type a short text, kept brief. */
function typingDelay(text: string) {
  return Math.min(1600, Math.max(550, 380 + text.length * 8));
}

export function TypingBubble({ label = "Typing" }: { label?: string }) {
  return (
    <div className="luma-bubble is-them is-typing" role="status" aria-label={label}>
      <span /><span /><span />
    </div>
  );
}

/**
 * A teammate's reply as a run of chat bubbles. With `animate`, bubbles that
 * weren't on screen yet arrive one at a time behind a typing indicator, as if
 * sent one after another. History renders at once.
 */
export function ReplyBubbles({ id, content, animate, render }: {
  id: string;
  content: string;
  animate: boolean;
  render: (chunk: string) => ReactNode;
}) {
  const chunks = useMemo(() => splitIntoBubbles(content), [content]);
  const chunksRef = useRef(chunks);
  chunksRef.current = chunks;
  const instant = !animate || prefersReducedMotion();
  const [shown, setShown] = useState(() => instant ? chunks.length : (revealed.get(id) ?? 0));
  // Bubbles already on screen when this mounted don't animate in again.
  const firstShown = useRef(instant ? chunks.length : shown);
  const visible = instant ? chunks.length : Math.min(shown, chunks.length);
  const waiting = !instant && visible < chunks.length;

  useEffect(() => {
    if (!waiting) return;
    // Keyed on the count, not the text, so a streaming reply doesn't restart the wait.
    const timer = window.setTimeout(() => setShown(visible + 1), typingDelay(chunksRef.current[visible] ?? ""));
    return () => window.clearTimeout(timer);
  }, [waiting, visible]);

  useEffect(() => { revealed.set(id, visible); }, [id, visible]);

  return (
    <>
      {chunks.slice(0, visible).map((chunk, index) => (
        <div key={index} className={`luma-bubble is-them${index >= firstShown.current ? " is-arriving" : ""}`}>
          {render(chunk)}
        </div>
      ))}
      {waiting && <TypingBubble />}
    </>
  );
}
