# Web UI

The built-in web UI is the browser client for Shepherd's web surface. This page
describes what the UI shows and how its controls behave. Setup, private access,
the HTTP and event contract, limits, and error codes are in [Web API](web-api.md);
the UI uses only that API. Differences from Discord are in the
[surface parity matrix](surface-parity-matrix.md).

## Home and navigation

Choose **shepherd** to return Home. **New conversation** focuses the task composer.
Pick a device, agent, project, model and effort before sending. The plus menu opens image and skill tools. Home inserts skill requests into the draft. **Start a conversation** creates an
empty chat. If creation succeeds and the first send fails, the new chat opens with
the draft and attachments intact. Check history before retrying.

**All**, **Active** and **Archived** keep separate sidebar positions. **Active** includes
running chats, pending decisions and questions, and background work reported by the host.
On a phone, swipe from the left edge to open navigation and swipe the drawer left to dismiss it.
**View all** opens detailed history. Filter by Review, Waiting, Failed, Running, Background,
Offline, Idle or Archived. The refresh button reloads the catalog. Scroll down to load older
pages or choose **Load more conversations**.

Ctrl+K or ⌘K opens search. Enter a title, agent, device, project or text from a conversation
preview. Search checks loaded rows first, then reads older pages of unarchived history.
Closing search cancels outstanding requests and preserves your place in the sidebar.

Open the bell to see worker decisions and updated conversations. A decision links to the
worker inspector. Open the network button beside **New conversation** to browse swarms.
The selector opens on **Active swarms** for running turns, registered waits, background work and pending decisions.
**Needs attention** narrows this to pending decisions. **History** lists inactive and closed teams
by latest known turn or team update. Open a card to inspect the graph, list or communication history.
Resuming work moves an open team back to Active automatically. Filtering never retires workers or closes teams.
**All swarms** includes every root team across devices.
Teams with the default name **Team** display their manager conversation title,
including archived titles when available. Custom team names stay unchanged.
If the title is unavailable, the project and a short team ID identify the team.

Open the three-dot menu and choose **View swarm** or **Start swarm**. A manager
with workers also has a shortcut below the timeline showing worker and approval
counts. **Communication** opens the communication view. Opening the workspace leaves the manager's draft intact.

- **Graph** supports pan, pinch, zoom and fit. Solid links show delegation.
  Toggle **Recent peer messages** to show dashed links between visible siblings.
  Each pair gets one link regardless of direction or number of messages in the
  latest 100 messages per group. Select a dashed line with a mouse, Enter or
  Space to open that exchange. **Back to graph** restores the team scope.
- **List → Hierarchy** shows the tree and short assignment previews.
  **List → Assignments** groups tasks by manager. Select a worker to inspect
  history or expand the latest visible submission or escalation to that manager.
  The handoff can predate the current assignment. It records a worker's report,
  without implying acceptance. These groups reflect actual teams. Shepherd
  does not infer milestones from assignment text.
- **Show retired** includes former workers and their graph links.

Choose **New team** to select a manager. The inspector lets you respond to pending
decisions, interrupt active work and retire idle workers. The manager handles
delegation, redirection and sub-manager retirement. Check the roster for the outcome.

**Communication** shows messages, pending decisions and waits by team.
Choose a recent pair under **Exchange**. Use **Older messages** to move
back 100 at a time. Follow a reply to the original request, then return
with **Back**. Expand **Message details** to copy the relevant IDs.
A delivered timestamp means the message reached a turn or inbox read.
Acknowledgment confirms receipt only. A retired worker's history can remain
visible. See [native communication](web-teams.md#native-communication-trial).

**Direct links** in a conversation menu or worker inspector shows linked
devices and repositories, invitation status and pending transfers. Select
**View exchange** to read an active link. Use **Refresh** to update receipts
and retry state. Neither view starts a turn or changes an inbox. A pending
transfer does not establish that the peer is offline.

## Control Centre

Select the **User** row at the bottom of the sidebar to open **Control Centre**. Expand a device under **Devices**
to see registered agents and workspace paths from the loaded conversation list.
Choose a chat to open it or jump to **Host controls** or **Usage & limits** for
that device. The device selector in usage lets you check another machine without
switching chats. Account resets remain available only on the hub.

Under **New conversations**, choose a device, agent and project. Picking an agent
pins the defaults to its device. Where the agent reports a model catalog, choose
a model and one of its supported reasoning levels. Valid changes update Home and the creation dialog immediately in this browser. Choose **Done** to return. Model and effort apply only to new chats
with that device and agent. If either setting fails, Shepherd opens the new chat
without sending your task. Check **Model and effort** before sending.

**Display & alerts** controls theme, motion, text size and the unread dot on the
notifications bell.
**Diagnostics** lets you reset these browser preferences and conversation defaults
without deleting conversations or drafts.

## Fleet devices

The [Fleet dashboard](fleet.md) combines the hub and connected workers in
**All**, **Active** and **Archived**. Detailed history rows show the machine name and agent. Choose a device in **New conversation** to use that
device’s providers and project paths. Opening an existing conversation selects
its owner. A disconnected worker’s chats never run on the hub as a fallback.

The browser polls the roster every five seconds. During a temporary discovery
failure it shows a retry notice and retains the loaded list. After recovery it
refreshes the catalog even if the device list is unchanged. Check the owning
device’s history before retrying an interrupted submission.

## Transcript, work, and images

Assistant answers appear in the transcript. Tool calls, interim progress messages, and other work
appear in a work timeline between the request and the answer, and fold when the
turn completes.

Completed work remains collapsible even when a tool step failed. The work summary
shows the number of failed steps; expand it to inspect their details. Failed or
interrupted turns themselves retain expanded progress, and an interrupted turn is
labelled **Interrupted work** as soon as it stops. A turn the agent's own background work
started, with no message from you, opens with **Started when background work finished**.

Steps show their progress while they run. A plan and the agent's reasoning appear as
running steps that fill in as they stream: **Reasoning summary** when the agent
reports a summary of its reasoning, as both Codex and Claude do, or **Reasoning** for
reasoning itself. A running command shows its output so far. A finished command keeps
the end of what it printed (its last 4,096 characters, with `…` when truncated), and a failed one names its exit code, such
as **Running command · Failed · exit 1**; both survive a reload.

Work a delegated agent does appears inside its **Delegating to an agent** step: its
reasoning, tool calls and report, never as the conversation's answer. A background
agent that finishes after its turn still reports inside that step, and its result
then starts a new turn.

Completed Codex `imageView` items expose the existing local image, including
Playwright screenshots opened with `view_image`. Viewed images (`kind: "viewed"`)
are work artifacts: their previews are collapsed by default while working and fold
with completed work. Expand **Viewed image** to inspect them at full size.
Images explicitly embedded in assistant answers stay visible. Reloading history
restores the same behavior while source files remain available. Failed or unfinished view
items remain activity only; inspecting an image makes it visible to the web user.
Generated images appear immediately as assistant output, grouped with the following
final text under one Shepherd author label. Generation prompts live under a closed
**Generation details** disclosure. This also supports image-only responses and
history reload. Viewed work images use their filenames.

Assistant answers can embed registered images with Markdown, for example
`![Desktop view](/absolute/path/to/screenshot.png)`. The renderer resolves the exact
local source path (including URL-encoded paths) to its known conversation asset
URL. Plain links to registered images resolve to the same full-size asset. Images
remain inside the assistant message with their Markdown alt text as a caption.
Unregistered local paths, remote images, and arbitrary asset URLs remain image
placeholders; Markdown never registers or reads a new file. References to older
images work when their artifact metadata is loaded in the current conversation.

## Usage and limits

The **Usage & limits** panel in Control Centre has an agent selector from the registered providers. It opens on the
selected conversation provider, or on the provider with a reset request that needs recovery.
The values are host account allowances shared across conversations, not
per-conversation budgets. Use **Refresh usage** to fetch fresh allowances.

Allowance labels and optional subtitles come from the provider adapter.

For providers that support resets, each available, unexpired, supported credit has a
**Use reset** button. **Use available reset** lets the provider choose from its inventory;
the UI does not assume an expiry ordering. The UI keeps the provider-scoped request key
and selected credit ID in session storage, so a reload in the same tab can check an
attempt whose outcome is unknown. Until it resolves, only **Check unresolved reset request**
is allowed. Reset controls work without a selected conversation.

The same panel shows every agent's allowance windows, reset times, plan, and extra usage.
Claude has no reset controls. A failed refresh keeps the selected account's last values
visible with **Last known data** and an error. Switching agents clears those values;
an initial failed load never substitutes another account's data. Closing the panel aborts
pending reads.

**Conversation context**, in the composer, shows context telemetry, which can be
empty before the first turn.

## Conversation management

Click the title to see conversation details. **Conversation menu** includes
**Rename**, **Fork conversation** and **Archive conversation**. Renaming updates the title and list. Forking selects the
new conversation while preserving the source, its handle and its draft. Archive
asks for confirmation, clears the local selection and detaches the web handle;
it does not delete history. Archive and fork are disabled during active work or
pending approvals, with the same check enforced by the API.

Open an archived row for a read-only history preview. The preview does not resume a
session. Select **Restore conversation** to return it to **All**, then select the chat
to resume it. A provider or older host without archived history support may show only
the saved preview. Refresh the archive if a preview has expired.
Pagination and delayed responses are scoped to the chosen
view so switching filters cannot mix lists. The currently open conversation keeps
its title while browsing the other view. Other clients sharing an archived handle
will need to refresh and restore/resume it before sending again.

After an uncertain fork response, refresh the conversation list before retrying.
The UI does not automatically retry management writes. These controls use the
shared core thread operations; they add no separate conversation storage.

## Skills controls

**Conversation menu → Skills** opens a dialog. It lists workspace
skills with descriptions, scope, effective enabled state, and expandable paths.
Filter by name, description, scope, or path; discovery errors remain visible even
when filtering. Enable/disable uses the exact listed path, so duplicate names in
different scopes remain distinct. Changes use the shared Discord control action and
can affect other conversations through shared Codex configuration.

**Reload skills** refreshes discovery after installation or file changes. The UI
reports effective-state overrides, distinguishes empty discovery from failure, and
requires reloading after a failed update before offering another toggle. Requests
from a closed settings panel cannot overwrite a newly opened panel. This adds no
skill installation, file editing, or per-conversation configuration semantics.

## Markdown diagrams

Assistant responses and draft previews render fenced `mermaid` code blocks as
diagrams, including flowcharts and sequence diagrams. **Show source** switches
to the original diagram code, and **Copy** copies that source in either view.

Incomplete, invalid, or oversized diagrams display their source instead. Rendering
is deferred briefly while text streams. Diagrams use the dark theme, fit the
transcript width, and scroll within their container on narrow screens. Diagram
links are disabled; SVG images isolate diagram styles from the surrounding UI.

## Answering agent questions

Structured questions from either provider appear as a form in the selected
transcript: Codex `item/tool/requestUserInput` requests and Claude `AskUserQuestion`
calls. Claude questions always block, and a question that allows several answers
shows checkboxes (**Choose one or more answers**). Blocking
requests display **Waiting for your answer** and suppress the working/writing
indicators while the request is pending. Nonblocking requests display **Shepherd
has a question** while the agent continues working.

Select an option, choose **Write another answer** when custom text is allowed, or
fill a free-text field. Secret answers use a password input. No option is selected
automatically; **Submit answers** stays disabled until every question has a
nonempty answer. Multiple questions submit together. **Skip questions** explicitly
returns no answers, rather than accepting a recommended choice. Answer and skip
controls are disabled while disconnected or another write is busy.

Reload/reconnect restores pending questions from the API, but unsubmitted answer
drafts are not persisted. Submitted, skipped, withdrawn, interrupted/completed-turn,
and stopped-session requests disappear. A host restart does not restore pending
forms. Ordinary questions in assistant prose do not create interactive requests.
Pending questions use the same lifecycle guards as approvals.

See [desktop/mobile examples](user-questions.md) and the
[API answer contract](web-api.md#structured-user-questions). Codex questions were
reviewed on 2026-10-09 against `7e30d66` in
[PR #88](https://github.com/triloy8/shepherd/pull/88); Claude questions on
2026-10-10 on PR #90.

## Compact layout and navigation

The conversation title and the device/project line open **Conversation details**.
Connection status appears above the transcript. The options sheet supports arrow
keys, Home, End, Enter and Escape. On desktop, the back arrow returns to history.
On phones the drawer traps focus. Drag a sheet handle down to dismiss it.

Open **Control Centre → Devices** and expand the hub to see its battery percentage
and charging state on supported Linux and Android hosts. Low discharging batteries
(20% or less) appear in amber. The indicator refreshes every 30 seconds while
the details are visible. Unavailable readings are hidden.

The composer floats over the transcript with inset edges and a subtle bottom fade.
The draft appears above a row of controls with an attachment button on the left
and a circular send or interrupt button on the right. Long drafts scroll internally
at the height limit. The attachment and send/interrupt buttons retain 44px touch targets. Routine helper copy is screen-reader-only;
connection state remains visible, and the placeholder identifies follow-up drafts. Images, image errors, and send failures remain visible.

The transcript reserves the measured composer height so the last message is not
covered, including while attaching images or composing a long draft. If following
latest output, composer growth maintains that position; reading older messages
keeps automatic follow disabled. The app follows the visual viewport at normal
zoom, tracking both its height and vertical offset so Safari keyboard panning does
not lift the composer away from the keyboard. The page itself is fixed; transcript
and composer scrolling stay inside their containers. Pinch zoom retains
normal browser behavior. Bottom padding accounts for safe-area insets when the
keyboard is closed; a keyboard-reduced visual viewport uses a tighter 4px gap.

## Compact and revert

**Conversation menu** provides **Compact conversation** (also offered in
**Conversation context**). Compaction reports that
it started; timeline activity and turn lifecycle show progress/completion.

Each persisted user message has **Revert from here** under its text beside **Copy**.
Image-only messages also have revert. The action opens a confirmation with the
selected message preview and explains that this turn (including its response) and
all later turns will be removed. File edits, commands, and other side effects are
not undone. After a successful revert the selected text and available inline images
replace the draft. Fork first to preserve a copy. Cancel is focused by default.
Optimistic messages without persisted history do not offer revert.

Both compact and revert are disabled during an active turn or pending approvals,
with matching server enforcement. Revert also requires an online connection and
blocks other conversation writes while running. The selected turn ID is passed
directly to the provider; there is no turn-count input or rollback control.

Revert refreshes history by replacement, clears old pagination, and invalidates
prior event replay. Provider `thread/reverted` notifications trigger the same
recovery. Revision checks recover even if a reset event was missed; stale in-flight
history pages cannot restore removed turns. An ambiguous failure prevents another
revert until history is successfully reloaded, even after closing and reopening the
confirmation. A removed selection cannot be submitted. Reload failures keep recovery
pending. Discord `!rollback` is retired with a notice pointing to this web action.

## Host controls

In Control Centre, **Host controls** opens host status, running and checkout commits,
remote refs, restart, and deploy. Rollback appears when a validated deployment recorded a previous running revision for this checkout. These controls work without selecting a conversation.
In Fleet, use the device selector to confirm the target independently of
the open chat. Foreground workers expose status only. Both actions require
confirmation because they affect every surface on the selected device. Leave the
branch blank for stable main or enter a preview branch; deploy main to return to
stable. Either may be started while agents work. A restart, and a deploy once it
validates, waits for running turns, background tasks and pending approvals, showing
what it waits for; messages that would start new turns are refused meanwhile with
a "restarting" message, while reading, steering active turns, interrupting and
answering approvals keep working. If the work has not
finished after 30 minutes, Shepherd keeps running and accepts new turns again.

Deployment runs in the background and status polls show validation progress,
validation failure/restoration details, or restart. Command output is rendered as
plain text in a bounded, scrollable area. The UI remembers its pending request in
session storage and continues checking after closing the dialog or reloading the
page. It never automatically resends a lost request. An unknown outcome requires
checking status before explicitly requesting another action.

When the selected device restarts, the UI attempts to resume its open
conversation. Restarting another device refreshes the list and leaves the
open chat in place. Drafts in the current page are keyed by device and thread. Resume failures remain visible and the saved selection is
retained for manual recovery. Check running/checkout commits to verify a deployment:
restart alone does not establish success. Detailed operation logs are not persisted
across host restarts; full output remains in host logs.

If another tab or operator restarts the host, a missing conversation handle
triggers an identity check. A changed host instance lets the tab resume that
thread on the same device. If the identity is unchanged or unavailable,
use **Resume conversation**. Recovery never resends a message or approval.

Opening the dashboard while the listener is shutting down shows a reconnect
page. It checks health every three seconds and reloads after a successful
response. If the listener is already offline when you first open the URL,
the browser may show its own error page. Retry once the service returns.

Existing tabs reconnect without a full page reload. Reload the page when you want
to load newly deployed web UI assets; in-memory unsent drafts do not survive a page
reload.

## Image attachments

The composer supports **Attach images**, clipboard image paste, and file drop.
PNG, JPEG, GIF, and WebP are accepted: up to four images, 5 MiB each, 10 MiB total.
Convert unsupported formats before attaching. Thumbnails show filenames and individual
Remove controls. Send images with text or on their own, including as follow-ups to
an active turn. Conversation history shows inline raster previews alongside the
user message; unsupported historical attachments have a placeholder.

Image drafts are kept per thread when switching conversations or reconnecting in the
current page. Failed sends retain both text and images; inspect the conversation
before retrying an uncertain request. Successful sends clear only submitted
attachments. Draft images are in memory and do not survive a full page reload;
sent attachments are read back from provider history. Remote or unregistered image URLs in agent Markdown
remain non-fetching placeholders; registered artifacts resolve as described above.

## Conversation history

Each conversation has its own transcript. Use **Load earlier messages** to read
older turns in that transcript. There is no separate turn/item inspector in web;
Discord retains its history commands for navigating conversations within a channel.

For a backend-error banner after a new Codex conversation's first message, see the
[known first-message history race](errors.md#codex-first-message-history-race-leaves-a-backend-error-banner).

## Conversation list freshness

The conversation list shows the most recently updated conversations first, in
the All, Active and Archived views. It refreshes after selected-turn activity, when
the page regains focus/visibility, and every 30 seconds while visible. Refresh shows a
busy indicator. Automatic refresh pauses after loading more conversations to avoid
collapsing older pages; manual Refresh returns to the newest page and resumes it.

## Logbook

Open the conversation menu → **Logbook** to browse the mapped project's
threads, filter by post kind or search text. Enter `>>42` or `board:demo:42`
for a specific post. **Read post** shows its text and same-board backlinks.
Select **Thread** to see replies. No running turn or team is needed.

**Following** checks updates on demand. Open it from a post or thread for
a thread filter, or from the thread list to observe the board. Optionally
narrow by author and kind. **Mark shown as seen** clears displayed Observe
references. **Unfollow** removes the subscription and its pending references.
Worker inspection is read-only. See [agent delivery modes](project-board.md#follow-new-posts).
