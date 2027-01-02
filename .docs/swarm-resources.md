# M5a · Resource awareness and long-running goals

**Active design · 2027-01-02.** Start with read-only quota awareness. The
tools, durable pause and automatic continuation below are proposals. No
alarm is armed by this document. See the [roadmap](swarm-roadmap.md) and
[interface audit](web-workspace-audit.md).

## One goal across several allowance windows

Imagine a user asking an agent to finish a test migration on the laptop.
The goal is fixed until the user changes it. Done means the agreed suite
passes and the agent supplies the revision and test results. The user
permits automatic continuation through Friday with up to three resumptions
and wants 15% left for interactive work. These are example choices.

1. At 86% used in a five-hour window, the agent has crossed that reserve.
   It finishes a safe unit, records the last verified revision, remaining
   failures and next command, then ends the turn. It avoids starting a
   second build or delegating more work.
2. Shepherd shows **Paused for quota · Next check 17:00**. No turn stays
   open. The owning host stores the checkpoint and next check locally.
3. At 17:00 the host refreshes the applicable windows without calling a
   model. The short window has reset but weekly usage is now 92%. The
   host moves the check to the reported weekly reset. If that falls past
   Friday, it stops automatic continuation and shows why.
4. If capacity returns within the agreed limits, Shepherd resumes the
   original conversation once. The agent checks the working tree, pending
   decisions, inbox and previous command results before continuing.
5. The agent submits evidence when the goal is satisfied. Completion or
   a request for human review ends automatic retries. Only an authorized
   reviewer can approve the work.

A reset time predicts when to **check again**. It promises neither fresh
capacity nor a particular start time.

## What exists today

| Source | Reuse | Limit |
| --- | --- | --- |
| [Account limits](../shared/protocol/account_limits.ts) and [Web API](web-api.md) | Provider availability, observation times, stale flags, nullable window usage, reset times, status and ordinary usage eligibility | Allowance may be shared across conversations and machines. Some providers report partial data, event snapshots or no subscription windows. |
| [Host metrics](../server/adapters/shared/browser_host_metrics.ts) | Optional CPU and RAM percentages in Devices | RAM uses free and total memory. This cannot establish reclaimable memory, pressure or safe build capacity. |
| [Agent tools](../server/core/surface/swarm_manager_tools.ts) | Native tool discovery, active-turn identity and waits for replies, acknowledgments or children | No quota alarm condition. Reading the inbox consumes deliveries. |
| [Local SQLite](swarm-storage.md) | Host-owned state and transactional recovery | Schema v6 has no goal continuation records. Existing message waits must survive a pause. |
| [Signals](volatile-webhook-signals.md) | An independently running job can report a result | Callback routes are volatile across restarts. A callback URL cannot serve as a durable alarm. |

Keep four quantities separate. A context window measures how much fits
in a conversation. Provider allowance is shared consumption. A goal budget
limits the work a user authorized. Host pressure describes a machine.
None can be reliably calculated from the others.

## First implementation · Read-only agent access

Propose a native `agent_resources` tool for an active turn. Bind the device,
provider and conversation from trusted runtime context. Reuse the account
reader behind Usage & limits and its refresh limits. Do not have a model
call the dashboard, collect the inbox or load a skill to get these facts.

Return a small snapshot. Illustrative field names follow.

```json
{
  "provider": "codex",
  "scope": "shared_account",
  "availability": "available",
  "checkedAt": "2027-01-02T15:40:00Z",
  "stale": false,
  "ordinaryUsageAllowed": true,
  "windows": [
    { "label": "Session", "usedPercent": 86, "resetsAt": "2027-01-02T16:00:00Z", "stale": false },
    { "label": "Week", "usedPercent": 64, "resetsAt": "2027-01-05T00:00:00Z", "stale": false }
  ]
}
```

Preserve window IDs, grouping, applicability, status, observation time and
source where available. Normalize time units at the adapter. Keep unavailable,
unknown, stale, limited and not-applicable distinct. Show timestamps in the
user’s local time. Avoid raw account IDs, balances, credentials, transcripts
and unrelated device details. Coalesce concurrent reads, especially when
several workers consult the same provider. Refresh on demand with bounded
timeouts. Keep ordinary turns free of recurring prompt and polling costs.

Agents decide whether to reduce parallelism, shorten a work unit, checkpoint
or continue. A manager can consult the same snapshot before dispatching.
Allow an agent to be more conservative than the user’s limits. It cannot
raise a cap, redeem a reset, enable paid overage, switch provider, move work
or expand authority on its own. No new concurrency cap is required.

**Exit test.** With fake providers, compare tool and dashboard readings for
fresh, stale, missing, percentage-free and multiple-window responses. Verify
that a read cannot create a turn, consume mail, redeem a reset or change state.
Check that a burst of simultaneous worker reads shares a provider request.

## Second implementation · Cooperative pause

Start with a user-approved fixed goal on one existing conversation. A goal
can be a bounded instruction and completion criteria attached to a thread.
It needs no permanent agent identity, task graph or general scheduler.

- The user sets the outcome, scope and whether automatic continuation is
  allowed. Make the reserve, expiry and finite wake allowance visible.
  A manual pause always wins. The agent can choose an earlier checkpoint.
- Save progress **before** the last available turn. Record verified evidence,
  remaining work, next safe action and outstanding operations. Keep credentials
  and raw transcripts out. If a provider cuts a turn short, use the last
  committed checkpoint and mark later effects uncertain.
- Commit checkpoint and pause together before telling the agent it may end
  the turn. A failed save must be visible. Never claim a wake is scheduled
  until the owning host confirms persistence.
- Pausing model work leaves external jobs and other conversations independent.
  An already running build may finish or continue to incur cost. Show these
  separately. Do not kill jobs, cancel approvals or retire workers implicitly.
- A pause gates **automatic** turn starts on that thread, including peer
  delivery, child completion and signal-driven starts. Retain pending events
  under their respective delivery contracts. Coalesce reasons at resume.
  A human can give instructions, change or cancel the goal while paused.

Test manual pause and resume across a clean reopen before adding a timer.

## Third implementation · Durable, opt-in alarm

Use the existing host database. A candidate record holds the thread,
authorized goal revision and limits, checkpoint reference, pause reason,
next check in UTC, expiry, remaining wakes, state and dispatch attempt ID.
Keep an independent generation for cancellation and edits. One pending
continuation per thread is enough for the first trial. Keep it separate
from the current message wait and Logbook subscription cursors.

| Condition at a scheduled check | Host action |
| --- | --- |
| Completed, cancelled, expired, changed goal, retired thread or exhausted wake allowance | Invalidate the old alarm. Surface the outcome. |
| Owner offline or Shepherd stopped | Check overdue records once on startup. A sleeping device cannot guarantee wall-clock delivery. |
| Provider unavailable, stale, unknown scope or missing usable readings | Back off with a finite retry bound, then require manual review. Never assume a reset occurred. |
| One or more applicable windows block work | Recheck after the latest known blocking reset plus a small delay. Missing times or past predictions require bounded backoff. |
| Fresh data permits ordinary usage and every applicable reserve is met | Revalidate access, project, provider, goal revision, activity and pending decisions before claiming a turn. |
| Busy, draining, awaiting approval or an external result | Keep the appropriate wait. Recheck on the relevant event. A quota reset cannot satisfy an unrelated dependency. |
| Provider acceptance is ambiguous after failure | Reconcile against provider history and attempt ID. If uncertain, suspend for review instead of blindly resending. |

Check provider eligibility even if a percentage looks healthy. Use only
windows known to apply to the selected model. A weekly limit may dominate a
five-hour limit. Allow a configurable margin between pause and resume to
avoid repeated starts near the threshold. Give manual work priority.

Use a single timer for the next due check on each owning host. On startup,
clock changes and reconnect, reconcile from persisted UTC timestamps.
Atomically claim a due generation once, reserve its wake allowance and
recheck cancellation immediately before dispatch. Multiple alarms, manual
resume and a pending reply must converge on one admission decision. Recheck
shared capacity before starting another goal. Two devices may share an
account even when neither can establish that fact. Local admission cannot
guarantee a global spending cap.

The model receives the fixed goal, checkpoint and reason for waking.
The alarm uses a distinct runtime source and never impersonates a user.
A cancellation after provider acceptance can prevent future wakes but cannot
undo effects. Use normal interrupt controls for an active turn.

## Acceptance and decisions

Exercise a fake clock and provider first. Cover simultaneous timers, a reset
with unchanged usage, independent weekly limits, stale event-only reports,
manual cancellation during refresh, host sleep, restart during claim and
after provider acceptance, a changed workspace and a burst of waiting workers.
Assert zero paid turns while blocked, one authorized resume when eligible
and no further wake after completion. Check the original goal and evidence
survive compaction and restart. Measure checks, actual wakes and failed
recoveries locally without collecting message contents.

The first live experiment should use one laptop conversation, one bounded
goal and one allowed automatic continuation. Review the result before
enabling multiple workers or cross-device placement.

Decide before enabling unattended work whether reserves are per account,
per project or per goal, how long authorization lasts and how to handle
unknown usage. Start with a user-selected reserve, explicit
expiry and finite wake count per goal, with manual continuation when the
account or available capacity cannot be established. Board-triggered wakes,
spending permissions and broader delegation policy remain separate decisions.
