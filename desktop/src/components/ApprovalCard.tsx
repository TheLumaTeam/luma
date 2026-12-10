import type { ApprovalRecord } from "../../../shared/protocol";
import { approvalSentence, describeApproval } from "../utils/approvalText";
import "./ApprovalCard.css";

/** A permission request, shown in the conversation where the work is waiting. */
export function ApprovalCard({ approval, teammate, busy, onResolve }: {
  approval: ApprovalRecord;
  teammate: string;
  busy: boolean;
  onResolve: (allowed: boolean) => void;
}) {
  const { detailIsContent } = describeApproval(approval.tool, approval.arguments);
  const title = approvalSentence(teammate, approval.tool, approval.arguments);
  const detail = approval.arguments.trim();
  return <div className="luma-approval-card" role="group" aria-label={title}>
    <div className="luma-approval-card-title">{title}</div>
    {detail && (detailIsContent
      ? <pre className="luma-approval-card-detail">{approval.arguments}</pre>
      : <details className="luma-approval-card-more"><summary>Show details</summary><pre className="luma-approval-card-detail">{approval.arguments}</pre></details>)}
    <div className="luma-approval-card-actions">
      <button type="button" className="luma-btn-primary" disabled={busy} onClick={() => onResolve(true)}>{approval.tool === "approve_plan" ? "Approve plan" : "Allow once"}</button>
      <button type="button" className="luma-btn-secondary" disabled={busy} onClick={() => onResolve(false)}>Deny</button>
    </div>
  </div>;
}
