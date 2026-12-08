import { useEffect, useId, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { dialogQueue, type DialogRequest } from "../utils/dialogs";
import "./CommandSurfaces.css";

/** Draws the open `confirmAction` or `alertUser` request, if any. */
export default function DialogHost() {
  useEffect(() => dialogQueue.attachHost(), []);
  const request = useSyncExternalStore(dialogQueue.subscribe, currentRequest);
  return request ? <DialogPanel key={request.id} request={request} /> : null;
}

// `dialogQueue.current()` builds a new object on every call; keep one per
// request so React sees a stable snapshot.
let snapshot: DialogRequest | null = null;
function currentRequest(): DialogRequest | null {
  const next = dialogQueue.current();
  if (next?.id !== snapshot?.id) snapshot = next;
  return snapshot;
}

function DialogPanel({ request }: { request: DialogRequest }) {
  const messageId = `luma-dialog-${useId().replace(/:/g, "")}`;
  const panelRef = useFocusTrap<HTMLDivElement>(true);
  const isAlert = request.kind === "alert";
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dialogQueue.resolve(false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return createPortal(
    <div className="luma-command-output-backdrop luma-command-surfaces luma-dialog-host" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) dialogQueue.resolve(false);
    }}>
      <div ref={panelRef} className="luma-command-query-panel" role={isAlert ? "alertdialog" : "dialog"} aria-modal="true" aria-describedby={messageId}>
        <p id={messageId} className="luma-dialog-message">{request.message}</p>
        <footer>
          {/* Focus starts on Cancel, so Enter never confirms by accident. */}
          {!isAlert && <button type="button" data-autofocus onClick={() => dialogQueue.resolve(false)}>Cancel</button>}
          <button
            type="button"
            className={request.danger ? "luma-dialog-accept danger" : "luma-dialog-accept"}
            data-autofocus={isAlert ? true : undefined}
            onClick={() => dialogQueue.resolve(true)}
          >
            {request.confirmLabel}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
