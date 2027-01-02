# Section F · A unified workspace

**Proposal · 2027-01-02.** This is the next interface experiment in the
[swarm roadmap](swarm-roadmap.md). The [current UI](web-ui.md) already builds.
The changes below have yet to be implemented. The [workspace audit](web-workspace-audit.md)
adds a quota wait scenario for [M5a](swarm-resources.md).

## Start with one question

When I return to Shepherd on my phone, **what needs me, and what can keep going?**

Today the bell links to decisions and updates. **Open swarms** already lists
teams across devices. **Needs attention** filters pending decisions.
**Active swarms** includes registered waits. The details live in the worker
inspector, the team's Communication view and individual conversations.
The first experiment is to make the reason for a team's status visible
before opening it, then preserve the route back to the conversation.

## A first walkthrough

Imagine two teams named Layout, a scheduled research wake and a draft still open in chat.
The following rows illustrate proposed copy.

| Device and project | What the person sees | Where opening it goes |
| --- | --- | --- |
| Laptop · Chrome | **Needs you** · Brook requested approval | Existing worker inspector with the live decision |
| Laptop · Chrome | **Waiting** · Avery is waiting for Brook’s reply | Communication, focused on the request and its replies |
| Laptop · Research | **Waiting for quota** · Next check 17:00 | Alarm note, limiting allowance and cancel control |
| Phone · Sketch | **Status unavailable** · Last checked 12 minutes ago | Device status and retry |

1. Open the swarm selector from chat. Keep **Active swarms** as the default
   for the first test. Show a decision first even when its team also has waits.
2. Choose **Needs attention** to isolate decisions. Open Brook’s request.
   Recheck that it is still pending and authorized before showing controls.
   If another session resolved it, show that result and refresh the count.
3. Return to the same filter and scroll position. Switch back to Active and
   inspect Avery’s request. Show whether acknowledgement or a reply was
   requested, who owes it and the last confirmed state. Open linked evidence
   only on an explicit action with current access.
4. Inspect the research conversation. Identify which window is blocking it, when
   Shepherd will check again and how to cancel the alarm.
   Opening the view must leave the alarm and allowance unchanged.
5. Return to chat with the draft and attachments intact. Looking at a wait
   leaves it untouched. An unavailable phone stays visible even when the
   laptop reports zero pending decisions.

A queued transfer alone cannot explain why a recipient is unreachable.
Use the host's actual connectivity signal. When coverage is incomplete,
say which devices responded. Reserve “All clear” for complete, current results.

## First implementation slice

| Step | Scope | Exit check |
| --- | --- | --- |
| F1 · Fixture | Render the example using existing selector components and synthetic data. Compare with today's selector. | A reader finds the decision, peer wait and quota wait without opening unrelated teams. |
| F2 · Live summaries | Reuse authorized team and device summaries. Add missing counts and a bounded preview per team only where necessary. | Network inspection shows no per-team history fetch and no private message bodies in previews. |
| F3 · Inspection | Open the existing inspector or Communication view with device, team and request context. Preserve navigation state. | Stale links fail safely, Back restores the list, and passive inspection leaves coordination state unchanged. |
| F4 · Field trial | Repeat the walkthrough on a phone and laptop during a real handoff. | Compare missed decisions, wrong turns, requests fetched and time to evidence with the original path. Decide whether to expand. |

### Data and access

- Use Fleet device identity plus existing team and conversation IDs. Use
  request or message IDs within their route. Names are display labels.
  Keep ordering local to a route. Device clocks can disagree.
- The [team snapshot and message history](web-api.md#swarm-communication)
  already support detailed inspection. Read those on selection. A team
  snapshot can contain 100 messages. Fetching one for every card would be
  expensive and expose unnecessary content.
- Inventory the existing summary fields before changing the contract.
  If counts are missing, have each host return authorized counts, a bounded
  reason and a target reference alongside its listing. Refresh on relevant
  events and reconnect. Distinguish zero, partial, unsupported and unavailable.
  Keep the live decision authoritative. A preview grants no new access.
- If the target has retired, access changed or the request fell outside the
  latest page, explain what happened when known. Offer authorized history
  where available. Never silently select a similarly named conversation.
- Opening the selector must leave inboxes, acknowledgements, waits, Logbook
  cursors and subscriptions unchanged. It starts no turns, grants no contact
  and publishes nothing. Keep private direct traffic out of team summaries.

## How the workspace could grow

| Area | Existing entry point | Candidate extension after the first trial |
| --- | --- | --- |
| Conversations | Home, search, active and archived chats | Return to the exact draft after investigating work across devices. |
| Swarms | Selector, graph, list and assignments | Show which dependency is holding up a team and link to its owner. |
| Communication | Team history and [direct links](web-teams.md#direct-conversation-links) | Add an optional view of outstanding receipts and replies, with separate access checks for solo contacts. |
| Knowledge | [Logbook explorer and subscriptions](swarm-workspace.md#subscriptions) | Follow an explicit evidence reference to the original decision and back. Keep following a separate opt-in action. |
| Devices | [Fleet](fleet.md) and device controls | Show freshness and gaps in coverage. Link to M5a resource readings with explicit device and provider scope. |

Keep chat as the primary work surface. A combined timeline could help
reconstruct incidents later, but it would require ordering, filtering and
privacy rules across independent histories. Test whether focused links
answer the common questions first. No additional task model, skill or
automatic board wake is needed for this experiment.

## Verification before expanding

- Test 320 and 390 px with one panel at a time, then 1440 and 1920 px with
  room for a side inspector. Check keyboard navigation, focus restoration,
  screen-reader labels, long names and status cues independent of color.
- Exercise duplicate team names, two devices with the same thread label,
  concurrent decisions, child waits, delayed receipts, a negative reply and
  an acknowledged request whose reply is still outstanding.
- Disconnect a recipient, restart the hub while a decision is pending, then
  reconnect. Check that the row reconciles once. Repeat with revoked access,
  an older host missing summary fields and a retired worker.
- Compare network requests and host state before and after passive browsing.
  Check that traffic scales with visible summary pages and selected details.
  A large history must not force a phone to load every message.

## Decisions for the next design review

1. **Entry point.** Start in Open swarms, with the bell linking to the same
   inspector. Try a Home summary if people miss the selector.
2. **Scope.** Start across accessible devices with a device and project filter.
   Compare a current-project default if unrelated teams obscure urgent work.
3. **Attention.** Start with pending human decisions. Consider explicitly
   addressed questions next. Keep receipt delays informational unless someone
   chooses an escalation rule.

The first review should decide whether the walkthrough solves the return-to-chat
problem. Use that result to choose between deeper evidence links, solo contact
coverage and a broader activity view.
