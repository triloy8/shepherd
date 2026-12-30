import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { apiFor } from "../ui/src/api";
import { Approvals } from "../ui/src/components/Approvals";
import { revertedImages } from "../ui/src/components/RevertDialog";
import { createDraftStore } from "../ui/src/drafts";
import type { ApprovalRecord } from "../shared/protocol/approvals";

test("revert restores the original prompt and inline raster images with fresh draft identities", () => {
  const url = "data:image/png;base64,YQ==";
  const first = revertedImages([url]);
  const restored = revertedImages([url, "https://example.invalid/x.png", "data:image/svg+xml;base64,YQ=="]);
  const draft = createDraftStore()("thread");
  draft.restore("existing", first);
  const old = draft.snapshot();
  draft.restore("original", restored);
  draft.accepted(old.revision, old.images);
  expect(draft.snapshot().text).toBe("original");
  expect(draft.snapshot().images).toHaveLength(1);
  expect(restored[0]).toMatchObject({ name: "attachment-1.png", url, bytes: 1 });
  expect(restored[0]?.id).not.toBe(first[0]?.id);
});

test("permissions offer feedback only when declining is an available decision", () => {
  const permission: ApprovalRecord = {
    kind: "permission", approvalId: "approval", choices: [{ value: "a", intent: "allow", label: "Allow" }],
    activity: { kind: "command", command: "pwd", cwd: null }, reason: null,
    status: "pending", threadId: "thread", sessionId: "session", createdAt: "", updatedAt: "",
  };
  const render = () => renderToStaticMarkup(createElement(Approvals, { approvals: [permission], busy: false, decide: () => {} }));
  expect(render()).not.toContain("Feedback if declining");
  permission.choices.push({ value: "b", intent: "deny", label: "Decline" });
  expect(render()).toContain("Feedback if declining");
});

test("decision transport keeps optional feedback separate from question answers", async () => {
  const original = globalThis.fetch;
  const requests: unknown[] = [];
  try {
    globalThis.fetch = (async (_path: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }) as typeof fetch;
    const api = apiFor("");
    await api.decide("c", "approval", "b", undefined, "Use a different directory");
    await api.decide("c", "approval", "a");
    await api.decide("c", "question", "q", { answer: ["blue"] });
    expect(requests).toEqual([
      { decision: "b", reason: "Use a different directory" },
      { decision: "a" },
      { decision: "q", answers: { answer: ["blue"] } },
    ]);
  } finally { globalThis.fetch = original; }
});
