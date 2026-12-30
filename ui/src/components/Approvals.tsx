import { useState } from "react";
import { UserQuestions, type DecideQuestion } from "./UserQuestions";
import type { ApprovalRecord } from "../../../shared/protocol/approvals";
import { Check } from "../icons";
import "../Transcript.css";
import { describePermission } from "../../../shared/protocol/activity";
export function Approvals({ approvals, busy, decide }: { approvals: ApprovalRecord[]; busy: boolean; decide: DecideQuestion }) {
  if (!approvals.length) return null;
  return <section aria-label="Pending requests" className="space-y-3">
    {approvals.map((approval) => approval.kind === "question" ? <UserQuestions key={approval.approvalId} request={approval} busy={busy} decide={decide} /> : <Permission key={approval.approvalId} approval={approval} busy={busy} decide={decide} />)}
  </section>;
}

function Permission({ approval, busy, decide }: { approval: Extract<ApprovalRecord, { kind: "permission" }>; busy: boolean; decide: DecideQuestion }) {
  const [feedback, setFeedback] = useState("");
  const { title, detail } = describePermission(approval.activity);
  return <div className="approval-card transcript-request">
    <div className="request-label">Your approval is needed</div>
    <h3 className="whitespace-pre-wrap">{title}</h3>
    {approval.reason && <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-muted">{approval.reason}</p>}
    {detail && <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer">Request details</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-canvas p-3">{detail}</pre></details>}
    {approval.choices.some(choice => choice.intent === "deny") &&
      <input className="decline-feedback" aria-label="Feedback if declining" placeholder="Optional feedback if declining"
        disabled={busy} maxLength={4096} value={feedback} onChange={event => setFeedback(event.target.value)} />}
    <div className="request-actions">{approval.choices.map(choice =>
      <button key={choice.value} className={choice.intent === "allow" ? "button-primary" : "button-secondary"} disabled={busy}
        onClick={() => void decide(approval.approvalId, choice.value, undefined, choice.intent === "deny" ? feedback.trim() || undefined : undefined)}>
        {choice.intent === "allow" && <Check size={16} aria-hidden="true" />}{choice.label}
      </button>)}</div>
  </div>;
}
