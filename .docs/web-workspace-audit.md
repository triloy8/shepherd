# Shepherd workspace audit · 2027-01-02

**Recommendation.** Keep chat focused on the conversation. Show a short
reason for waiting in the places people already check for progress. Give
the person a direct route to evidence or intervention. Put provider-wide
controls in Usage & limits.

This is a product review and test plan. The [Section F proposal](swarm-workspace-plan.md)
covers the cross-device workflow. [M5a](swarm-resources.md) defines the
proposed resource and goal behaviour. See the [current web guide](web-ui.md)
and [V1 review](web-v1-review.md) for existing functionality and regressions.

## What was inspected

- Firefox against the isolated fixture with [PR #163](https://github.com/triloy8/shepherd/pull/163).
  At 390 × 844 Home exposed In progress, Recent, View swarm and View all.
  The drawer led to User → Control Centre → Usage & limits. The panel
  identified the account as shared, showed the reset time and offered a
  separate reset action. Values came from the fixture.
- At 390 px the conversation menu had ten entries, including Details,
  Logbook, Direct links and Start swarm. At 320 × 640 Details showed
  connection, host, project, agent, model, effort and conversation ID.
  Neither sheet needed horizontal page scrolling in this walkthrough.
- At 1440 × 900 the global Swarms view showed the empty state and New team.
  The earlier Firefox and Linux WebKit tests for #163 exercised a populated
  team, Communication, worker inspection and draft preservation at 320,
  390, 1440 and 1920 px.
- Reviewed the catalog, notification, device, host control, conversation,
  communication and knowledge flows in source and the existing guides.
  This was a single-device fixture. Physical iOS, real multi-device
  contention, assistive technology and long-running goals need separate trials.

## Findings by workflow

| Person’s question | Current path and friction | Proposed change and success criterion |
| --- | --- | --- |
| What needs me now? | Home, Active, the bell and Needs attention each show parts of the answer. A busy agent and a human decision can both appear active. | Put pending decisions first with a direct route to the live inspector. A person can identify an approval without opening every team. |
| Why has work stopped? | History has status filters. Swarm details expose waits. Provider capacity lives separately. | Reuse a single reason in Home, history and swarm rows. Distinguish a peer wait, quota pause, explicit pause, failure and unknown device status. A scheduled pause stays discoverable. |
| Where do I inspect a team? | The deployed manager transcript repeats navigation below the last message. Home’s View swarm opens a global selector, while the conversation menu opens a particular team. | Keep #163’s uncluttered transcript. Use **Swarms** for global browsing and **View swarm** for a particular manager. Preserve the worker inspector’s sub-team route. |
| How do I reach the message? | Team exchanges, direct contacts and project knowledge have different audiences. A global transcript would combine incompatible access scopes. | Link a wait to the existing exchange by route and request ID. Keep Direct links private. Show the original decision only with a fresh access check. Back returns to the same selection. |
| What can this agent afford? | Details identifies the agent and host. Usage & limits requires separate navigation. The context meter measures a different constraint. | Link from Details to Usage & limits with that host and provider selected. Show data age and all relevant windows. Reading a quota must never spend a reset. |
| Can I leave this running overnight? | A conversation can wait for peers. There is no durable time-based continuation control. | Prototype a goal section in Details, with the approved outcome, evidence, next check, expiry, remaining wakes and cancel control. Test whether the user can explain when the next paid turn may start. |
| Is the machine available? | Devices shows health and Host controls can restart a service. A disconnected device can disappear from the roster. | Keep unavailable work visible with last known device and freshness. A missing device must not turn a partial result into “all clear”. Keep restart actions away from routine quota checks. |
| Can I get back to my draft? | Chat, a team dialog and a worker inspector can stack. A restart can invalidate an open handle. | Preserve device, thread, filters, scroll position and draft through inspection. [PR #162](https://github.com/triloy8/shepherd/pull/162) covers recovery after restart. A full reload can still lose an in-memory draft. |
| Can I find past work? | Search, View all and Archived expose different parts of history. Similar titles can occur on multiple hosts. | Keep search for lookup and history for filtering. Include device and project when titles collide. Never resume by display name. |
| Where does shared evidence belong? | Logbook can show threads and backlinks. Private handoffs and public decisions can disagree. | Show an explicit evidence link from the reviewed result. Retain the original author and revision. Viewing a link leaves subscriptions and inbox receipts untouched. |

## First prototype

Use the current selector and conversation list with synthetic summaries.
Reuse the existing bell for decisions and the existing Details sheet for
inspection. Leave the transcript, composer and menu length unchanged.

| Row | Reason shown | Open |
| --- | --- | --- |
| Layout · laptop | Needs you · Approve Brook’s change | Live worker decision |
| Research · laptop | Paused for quota · Next check 17:00 | Fixed goal, checkpoint and limiting window |
| Review · phone | Waiting for Avery’s reply | Original request and replies |
| Render · desktop | Status unavailable · Last checked 12 min ago | Device status |

A pause and an approval may coexist. Keep the decision visible and show
other conditions in Details. A quota check alone does not belong in the
bell. Ask for attention when authorization expires or intervention is
required. Do not promise “resumes at 17:00” when the provider may still
be limited.

On a phone, let one sheet replace the previous view and restore focus on
Back. On desktop, keep the list visible when there is room. Avoid adding
a permanent status strip, a second inbox or a new dashboard for each feature.

## Evaluation sequence

1. **Baseline.** Repeat the current workflow at 320, 390, 1440 and 1920 px.
   Record taps, wrong destinations, requests and time to evidence.
2. **Compare the fixture.** Ask a reader to find the required decision,
   identify the blocking allowance, cancel a scheduled continuation and
   return to an untouched draft. Test keyboard-only use, screen-reader
   labels, text enlargement, landscape and the software keyboard.
3. **Check the data boundary.** Use summary reads only until a detail is
   opened. Verify no per-team history fan-out, automatic inbox consumption,
   paid wake, reset action or private preview. Simulate stale limits, an
   offline device, revoked access, long titles and duplicate conversation names.
4. **Field trial.** Repeat with a real laptop-led handoff and a phone observer.
   Compare the same measures. Expand only where the trial exposes friction.

The first useful implementation pairs read-only agent quota access with
the Details link. The pause rows can use fixtures until durable continuation
passes the [M5a acceptance tests](swarm-resources.md#acceptance-and-decisions).
