# M5a · Resource awareness and conversation alarms

**Draft implementations · 2027-01-02.** [PR #165](https://github.com/triloy8/shepherd/pull/165)
exposes local resource snapshots. [PR #166](https://github.com/triloy8/shepherd/pull/166)
implements one-shot alarms and optional allowance checks through schema 8.
Neither PR is deployed. Human-facing controls are next. See the [roadmap](swarm-roadmap.md)
and [interface audit](web-workspace-audit.md).

Agents decide how to use their allowance, organise work and leave context.
There is no goal record, task identity, required checkpoint format, persistent
agent identity or default reserve. Existing permissions still apply.

## A long session on the laptop

1. An agent sees 86% used in a five-hour window. It finishes a small test,
   leaves the revision and next command in the conversation, sets a one-shot
   alarm for the reported reset and ends its turn. Another agent might keep
   going. Shepherd imposes no threshold.
2. If the agent requested a minimum remaining allowance, the owning host
   refreshes usage at the due time without starting a model turn. A weekly
   window may still block the wake. Show the limiting window and next check.
3. When eligible, the conversation gets a normal turn with the optional
   note. The agent checks intervening messages and actual work before
   deciding what to do. It may finish without scheduling anything else.

A reset is a hint about when to check. Allowance can be shared across
machines. A snapshot reserves no capacity.

## First slice · agent_resources

Expose a no-argument native tool to the active conversation, including solo
sessions. Resolve the provider and host from the caller. Reuse the
[account reader](../shared/protocol/account_limits.ts) and local host counters.
Report availability, source, freshness, ordinary usage eligibility, usage
and reset times per window, CPU and RAM usage and aggregate local activity.
Preserve unknown values. Keep account identity, billing, credits, raw errors
and other conversations private. No redemption, background polling or changes
to running work. Memory utilisation alone cannot establish memory pressure.

Later compare Fleet snapshots with explicit device, scope and sample age.
Remote placement, process limits and scheduling workers are separate decisions.

## One-shot alarms and optional allowance checks

| Tool | Behaviour |
| --- | --- |
| `agent_schedule` | Set a future time for this conversation with an optional free-form note and optional minimum remaining allowance. Retry with the same request ID to recover the receipt. |
| `agent_schedules` | Inspect this conversation's alarms, due times, conditions, next checks and outcomes. |
| `agent_cancel_schedule` | Cancel a pending alarm by ID. Repeated cancellation is safe. |

Scheduling returns immediately. The agent ends its own turn. An alarm
coexists with message waits, approvals and manual turns. It neither consumes
a reply nor suppresses another wake. Board subscriptions remain independent.

Use one table in the owning host's existing SQLite database. Store conversation,
request and alarm IDs, UTC due time, optional note and condition, provider for
conditional checks, next check, attempt state, dispatch receipt and outcome.
Deduplicate by conversation and request ID. Reject a changed payload on reuse.
Recover due rows on startup. A sleeping or offline device checks after return.

* Claim due work transactionally. Recheck cancellation, conversation status,
  authority and provider before dispatch. Defer while busy or awaiting approval.
  Stop on archival, retirement, revoked authority or incompatible provider change.
* Time-only alarms require no quota threshold. For conditional alarms require
  fresh, applicable evidence across all relevant windows. Never treat missing
  data as spare capacity. Bound rechecks with backoff and surface unresolved
  conditions for inspection. Never spend credits to force a wake.
* Use the existing turn path. Record acceptance before marking the alarm
  fired. If acceptance is ambiguous after a crash, reconcile against history
  or flag for review. Avoid blind replay. Cancellation after dispatch cannot
  undo a running turn. Make the race outcome visible.

The draft uses `minRemainingPercent` from 1 to 100. Omitting it skips quota
checks. A fresh provider report must confirm ordinary usage and enough
remaining allowance in every reported window. Separate model pools can
therefore delay each other. Recheck at the latest blocking reset or after
1, 2, 4 and 8 minutes without a usable reset. Five blocked checks trigger
review. These defaults are open to revision after live trials.

## Acceptance and decisions

1. Test caller isolation, shared concurrent reads, stale and partial reports,
   provider failure, redaction and turn changes. Compare a snapshot with
   Usage & limits. No live quota exhaustion is needed.
2. Use a fake clock and temporary database for duplicate requests, reopens,
   missed times, overlapping windows, busy turns, cancellation races, revocation
   and crashes around dispatch. Count actual model starts separately from checks.
3. Add Scheduled wakes to Details and [workspace fixtures](swarm-workspace-plan.md).
   Show who can cancel, the next check and why a paid turn might start.
   Keep the chat uncluttered. Test a user intervening before the due time.
4. Before deployment, review opt-in controls, retry bounds, retention and
   handling multiple due alarms. Trial one consenting conversation first.
   Keep collaboration advice in skills. Revisit M11 only with evidence of a
   coordination failure that needs independent task identity.
