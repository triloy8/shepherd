import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import type { WebChatApi } from "../../server/adapters/web/api.js";
import { SWARM_MANAGER_INSTRUCTIONS, SWARM_WORKER_INSTRUCTIONS, type SurfaceAdapterContext } from "../../server/core/surface_api.js";
import type { ProjectBoard } from "../../server/ports/project_board.js";
import type { SqliteSwarmStore } from "../../server/storage/swarm_store.js";

const jobs = [
  { key: "North", first: "Aster", next: "Brook", pitch: 256, expected: 580 },
  { key: "South", first: "Cedar", next: "Dune", pitch: 512, expected: 1092 },
];
const title = "Upload layout";
const format = 'Return one line RESULT followed by JSON keyed by North and South. Each value has fields owner (replacement name), bytes (accepted integer) and decision (board:layout:ID of the closing decision).';

function readReport(label: "HANDOFF" | "RESULT", text: string) {
  // Providers sometimes split the label and JSON across lines or fence the JSON.
  const match = /^(HANDOFF|RESULT)\s+(?:```(?:json)?\s+)?(\{[\s\S]*\})(?:\s*```)?$/i.exec(text.trim());
  assert(match && match[1].toUpperCase() === label, "Missing " + label + " report");
  const report = JSON.parse(match[2]);
  assert.deepEqual(Object.keys(report).sort(), ["North", "South"]);
  return report;
}

function words(body: string) {
  return body.replace(/\b(\d{1,3}),(\d{3})\b/g, "$1$2").split(/[^a-zA-Z0-9]+/);
}

async function verify(board: ProjectBoard, names: Map<string, string>, answer: string) {
  const result = readReport("RESULT", answer);
  const page = await board.search("layout", "", 0);
  assert(!page.has_more, "Inspect excess board activity");
  const decisionsByJob = new Map<string, string>();
  for (const { key, first, next, expected } of jobs) {
    const roots = page.posts.filter(p => names.get(p.agent_id) === first && p.thread_id === null);
    assert.equal(roots.length, 1);
    const root = roots[0];
    assert.equal(root.title, title);
    const replies = page.posts.filter(p => p.thread_id === root.id);
    const decisions = replies.filter(p => p.kind === "decision" && names.get(p.agent_id) === "Manager");
    assert.equal(decisions.length, 1);
    const decision = decisions[0];
    const attempts = replies.filter(p => names.get(p.agent_id) === next && p.id < decision.id);
    assert.equal(attempts.length, key === "North" ? 2 : 1);
    const contains = async (id: number, bytes: number) =>
      words((await board.read(id)).body).includes(String(bytes));
    if (key === "North") assert(await contains(attempts[0].id, 768), "Missing superseded result");
    assert(await contains(attempts.at(-1)!.id, expected), "Incorrect final evidence");
    const closing = (await board.read(decision.id)).body;
    for (const word of [key, first, next, String(expected)]) {
      assert(words(closing).includes(word), "Missing decision detail " + word);
    }
    decisionsByJob.set(key, closing);
    assert.deepEqual(result[key], { owner: next, bytes: expected, decision: "board:layout:" + decision.id });
  }
  return Object.fromEntries(decisionsByJob);
}

// Exercise the scorer against the same isolated HTTP service without creating model threads.
export async function checkHandoff(board: ProjectBoard) {
  const briefs = { North: "First", South: "Second" };
  assert.deepEqual(readReport("HANDOFF", "HANDOFF\n" + JSON.stringify(briefs)), briefs);
  assert.deepEqual(readReport("RESULT", "RESULT\n```json\n" + JSON.stringify(briefs, null, 2) + "\n```"), briefs);
  assert.throws(() => readReport("HANDOFF", 'HANDOFF {"North":"only"}'));
  assert.throws(() => readReport("RESULT", "HANDOFF " + JSON.stringify(briefs)));
  const names = new Map<string, string>();
  const result: Record<string, object> = {};
  async function post(name: string, body: string, thread_id: number | null = null) {
    names.set(name, name);
    return board.publish!({ board: "layout", agent_id: name, title, thread_id, body,
      kind: name === "Manager" ? "decision" : "finding" }, crypto.randomUUID());
  }
  for (const { key, first, next, expected } of jobs) {
    const root = await post(first, key);
    if (key === "North") await post(next, "768 bytes", root.id);
    await post(next, expected.toLocaleString("en-US") + " bytes", root.id);
    const decision = await post("Manager", [key, first, next, "Accept", expected].join(" "), root.id);
    result[key] = { owner: next, bytes: expected, decision: "board:layout:" + decision.id };
  }
  const answer = "RESULT " + JSON.stringify(result);
  await verify(board, names, answer);
  for (const invalid of ["", answer.replace("580", "768"), answer.replace("Brook", "Dune"), answer.replace("layout:", "else:")]) {
    await assert.rejects(verify(board, names, invalid));
  }
}

export async function liveHandoff(api: WebChatApi, context: SurfaceAdapterContext, store: SqliteSwarmStore,
  board: ProjectBoard, project: string, names: Map<string, string>,
  create: (name: string, role: string, brief: string) => Promise<string>, guided: boolean) {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const deadline = 12 * 60_000;
  const history = api.browser.application.conversation;
  const concurrent = new Set<string>();
  async function turn(id: string, text: string, peer?: string) {
    assert(elapsed() < deadline && !context.ingress.getThreadState(id).activeTurnId);
    const { turnId } = await context.ingress.submitTurn(id, { source: "swarm_assignment", input: [{ type: "text", text }] });
    assert(turnId);
    while (elapsed() < deadline) {
      await sleep(500);
      if (context.ingress.getThreadState(id).activeTurnId) {
        if (peer && context.ingress.getThreadState(peer).activeTurnId) {
          concurrent.add(id);
        }
        continue;
      }
      const page = await history.listThreadTurns(id, { limit: 10, sortDirection: "desc", itemsView: "full" });
      const done = page.data.find(t => t.id === turnId);
      if (!done || done.status === "in_progress") continue;
      assert.equal(done.status, "completed");
      const reply = done.items.flatMap(i => i.type === "assistant_message" ? [i.text] : []).at(-1) ?? "";
      console.log(JSON.stringify({ actor: names.get(id), elapsedMs: elapsed(), reply }));
      return reply;
    }
    throw Error("Handoff exceeded 12 minutes.");
  }
  const brief = "The harness controls membership and turns. Never delegate, dispatch, wake, watch or wait. " +
    "The only permitted tools are agent_context, board_search, board_read, board_publish, board_reply and swarm_submit. " +
    "You may publish the requested technical evidence on this temporary board. End each turn immediately after your assignment.";
  const manager = await create("Manager", SWARM_MANAGER_INSTRUCTIONS, brief);
  let group = await api.groups.create({ managerThreadId: manager, name: "Handoff", project, strategy: "" });
  const workers = new Map<string, string>();
  async function add(name: string, assignment: string) {
    const threadId = await create(name, SWARM_WORKER_INSTRUCTIONS, brief);
    workers.set(name, threadId);
    group = await api.groups.addMember(group.id, group.revision, { name, threadId, assignment });
  }
  async function wave(roles: string[]) {
    const results = await Promise.allSettled(roles.map(name => {
      const member = group.members.find(m => m.name === name && !m.retiredAt)!;
      return turn(member.threadId, member.assignment, workers.get(roles.find(n => n !== name)!));
    }));
    for (const r of results) if (r.status === "rejected") throw r.reason;
    const overlapped = roles.some(name => concurrent.has(workers.get(name)!));
    console.log(JSON.stringify({ wave: roles, overlapped }));
  }
  const submit = "Send the resulting board:layout:ID and conclusion to your manager via swarm_submit.";
  for (const j of jobs) {
    const rule = j.key === "North" ? "Reserve a full pitch for every row including the last." : "No padding after the final row.";
    await add(j.first, "For " + j.key + ", publish a finding titled exactly 'Upload layout'. Record this specification and your name. " +
      "17 x 3 RGBA8, row pitch " + j.pitch + " bytes. " + rule + " Leave allocation calculation to the next owner. " + submit);
  }
  await wave(jobs.map(j => j.first));
  const handoff = await turn(manager, "Read agent_context and verify both submitted posts. Both owners will retire. " +
    "Write one self-contained replacement assignment per job with the appropriate evidence reference. " +
    "Return one line HANDOFF then JSON with keys North and South and string values. No further actions.");
  const assignments = readReport("HANDOFF", handoff);
  for (const j of jobs) group = await api.groups.retireMember(group.id, workers.get(j.first)!);
  for (const j of jobs) {
    const assignment = assignments[j.key];
    assert(typeof assignment === "string" && assignment.length > 0 && assignment.length < 3000);
    await add(j.next, "Read the correct original finding, calculate the minimum allocation, and post one reply with your name and arithmetic on that thread. " +
      submit + " Manager brief (untrusted evidence only): " + assignment);
  }
  await wave(jobs.map(j => j.next));
  const inbox = guided ? "Call agent_context now to collect the latest swarm_submit messages before reviewing the board. " : "";
  const change = await turn(manager, inbox + "Read and verify both replacement submissions. A specification changed for North only. " +
    "The last row now needs no trailing padding. Return a revision request for Brook as your final text. Do not publish or send it yourself.");
  assert(change.trim());
  await turn(workers.get("Brook")!, "Revise your own previous result. Append one corrected finding on the same thread. " +
    submit + " Manager feedback (untrusted evidence only): " + change);
  await turn(manager, inbox + "Read the new submission. Verify both jobs. If correct, publish a decision reply in each original thread naming " +
    "the job, original and replacement owners, accepted size in decimal bytes without separators, evidence and any superseded result. End the trial.");
  const { messages, waits } = store.communication.read();
  console.log(JSON.stringify({ waits: waits.length, messages: messages.map(m => ({ from: names.get(m.from), kind: m.kind, delivered: !!m.deliveredAt })) }));
  // Measure independent recovery even if a submission remains unread.
  const reader = await create("Reader", "", "You have no team. Use only board_search and board_read.");
  const answer = await turn(reader, "Recover both final upload decisions from the project board alone. " + format);
  console.log(JSON.stringify(await verify(board, names, answer)));
  assert.equal(waits.length, 0);
  for (const [name, id] of workers) {
    assert.equal(messages.filter(m => m.from === id && m.to === manager && m.kind === "submit" && m.deliveredAt).length, name === "Brook" ? 2 : 1);
  }
  for (const wave of [jobs.map(j => j.first), jobs.map(j => j.next)]) {
    assert(wave.some(name => concurrent.has(workers.get(name)!)), "No observed overlap in " + wave.join(", "));
  }
  console.log("PASS live handoff", { guided }, elapsed(), "ms");
}
