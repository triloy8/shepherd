# Shepherd web interface review

The reference is the React V1 preview in triloy8/computer-dev. Shepherd keeps its
own name, real workspaces, host access checks and provider capabilities. Use
[the web UI guide](web-ui.md) for user instructions.

## Navigation and live activity

| Area | Expected result | Regression coverage |
| --- | --- | --- |
| Drawer | New conversation focuses Home. The network icon opens Swarms and marks pending worker decisions. All, Active and Archived retain independent list positions. Titles stay on one line. | web-ui-navigation.js, web-ui-chat-drawer.js |
| History | View all opens detailed history with all nine filters. Incremental loading has an explicit button as well as end-of-list scrolling. An archived item is read-only until restored. | web-ui-navigation.js, web-ui-management.js |
| Search | The magnifier and keyboard shortcut open a sheet. Search matches device, provider, project, name and stored preview across older pages. | web-ui-navigation.js, ui_catalog.test.ts |
| Activity | Show reviews before questions, failures, running and background work. Roll up worker counts without exposing worker threads as independent chats. Detached active summaries do not grant message access. | web_workspace_activity.test.ts, web_listing_membership.test.ts |
| Connectivity | Keep transient failures distinct from finished work. Retry fleet discovery, suppress stale badges and keep device IDs isolated. | web-ui-fleet-catalog.js, web-ui-fleet-recovery.js |
| Notifications | Pending worker decisions link to the inspector. The bell shows conversation activity. The mobile chat header follows V1's compact layout. | web-ui-navigation.js, web-ui-sheets.js |

## Conversations

| Area | Expected result | Regression coverage |
| --- | --- | --- |
| Header | The title and metadata open details. Desktop has a history shortcut. The options sheet replaces the separate chat swarm pill. Host battery stays in Devices. | web-ui-compact-layout.js, web-ui-devices.js |
| Details | Show host, project, provider, connection, thread ID, reported model and effort. Fork source is available for forks recorded in this tab. | web-ui-management.js |
| Actions | Rename, fork, compact, detach, archive and skill changes retain provider availability and live-turn guards. | web-ui-management.js, web-ui-provider-capabilities.js |
| Transcript | Keep streaming, history pagination, expandable work, rich Markdown, Mermaid, images, nested agent work, questions and replies. Open the team from the conversation menu and pending worker decisions from notifications. | web-ui-conversation-history.js, web-ui-live-steps.js, web-ui-generated-response.js |
| Revert | Confirm before trimming history. Restore prompt and available inline images after success. Missing filenames get generated names. File and command side effects remain. | web-ui-history-actions.js, web_ui_conversation.test.ts |
| Decisions | Render provider choices and send optional decline feedback only with a denial. | web-ui-management.js, web_ui_conversation.test.ts |
| Mobile | Check drawer swipe, sheet drag, blur, focus restoration, rotation, keyboard offsets and reduced motion. | web-ui-sheets.js, web-ui-compact-layout.js, web-ui-motion.js |

## Live data limits

- Activity is based on information known to the host. A restart can clear failure and
  detached-session information. Absence of a badge is not proof of success.
- A disconnected host cannot supply fresh history. After confirmed removal from the
  fleet its rows disappear. Older hosts may provide only an archived text preview.
- Preserve explicit refresh, empty-chat creation and resume-last-chat controls.
  These remain useful when a live host or provider rejects a request.
- Preview-only actions such as simulating failure, inventing a worker response,
  disconnecting a fixture and resetting demo data have no production side effects.
  Diagnostics resets browser preferences without clearing conversations.

## Home, composer and Control Centre

| Area | Expected result | Regression coverage |
| --- | --- | --- |
| Home | Prioritize active items and show four recent chats. Choose a device, project, agent, model and reasoning effort before sending. | web-ui-home.js, ui_home_options.test.ts |
| Drafts | Use the plus menu for images and skills. Preview formatted drafts and inspect attachments. Preserve stop and steer when supported. Home can request a skill by mention. Discovery depends on an existing conversation on that device and agent. | web-ui-task-tools.js, web-ui-model-capabilities.js |
| Devices | Expand a machine for status, reported metrics and workspaces. Retry failed discovery. Hardware icons use the available name and OS. Start a task on the chosen machine. | web-ui-devices.js, web-ui-fleet-recovery.js |
| Defaults | Apply valid browser-local changes immediately. Keep device and agent capabilities scoped to their target. | web-ui-centre.js |
| Usage | Switch devices and providers. Show reset countdowns and confirm before spending a credit. Retain recovery when the result is uncertain. | web-ui-usage-limits.js, web-ui-claude-limits.js |
| Host | Show running and checkout versions, deployment progress, and blocking work. Rollback requires a recorded previous running revision and a matching current checkout. | web-ui-centre.js, web-ui-rollback.js, web_host_controls.test.ts, deployment_service.test.ts |

## Swarms

| Area | Expected result | Regression coverage |
| --- | --- | --- |
| Workspace | Filter teams across devices by activity, pending decisions or history. Browse all teams with All swarms. Switch between the graph and list, focus nested teams and inspect workers without losing a manager draft. | web-teams.js, web_swarm_roster.test.js |
| Management | Start from an eligible manager. Adding workers, redirecting work and retiring a sub-manager require the manager to act. A submitted request does not establish completion. | web-ui-team-actions.js, web_teams.test.ts |
| Decisions | Scope decisions, interrupts and retirement to current team membership and revision. Keep workers out of the main conversation list. | web_teams.test.ts, web_listing_membership.test.ts |
