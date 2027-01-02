/** Core's front door for surfaces: the contract a surface implements and receives, and the core
 * services and errors it may use. Surfaces import core only through this module; everything else
 * in core is internal. Presentation helpers shared by surfaces live in `adapters/shared`. */

// The surface contract: what composition creates a surface with, and what a surface provides.
export type { SurfaceAdapter, SurfaceAdapterContext, SurfaceDefinition, SurfaceHealth, PreparedSurface } from "./surface/surface_adapter.js";
export type { SurfaceApplicationContext } from "./surface/surface_application_context.js";
export { FleetCoordinator } from "./fleet/coordination.js";
export { discoverHub, memberByAddress } from "./fleet/membership.js";
export { exploreBoard } from "./surface/board_explorer.js";
export { AgentCommunicationService } from "./surface/agent_communication.js";
export { SwarmService, SwarmError } from "./surface/swarm_service.js";
export type { ApprovalConversation, InteractionConversation } from "./surface/conversation_ports.js";
export type { TurnRoutingConversation } from "./surface/turn_routing_service.js";
export type { SurfaceListeningMode } from "./surface/surface_state_service.js";

// Conversation routing and actions.
export { executeTurnRouting } from "./surface/turn_routing_service.js";
export { classifySurfaceInput, type SurfaceInputClassification } from "./surface/turn_routing_policy.js";
export { executeSurfaceAction } from "./surface/surface_actions_service.js";
export { executeControlAction, type ControlActionRequest, type ControlActionsContext } from "./surface/control_actions_service.js";
export { planSurfaceRecovery, readSurfaceBinding, readSurfaceStatus } from "./surface/surface_snapshot_service.js";
export { detectImageMimeType } from "./common/image_media.js";
export { findThreadTurn } from "./conversation/thread_history.js";

// Expected failures surfaces present.
export { ApplicationActionError, type ActionFailure } from "./common/action_error.js";
export { ApprovalDecisionError } from "./conversation/approvals.js";
export { ThreadBindingConflictError } from "./conversation/conversation_routing_service.js";

// Runtime lifecycle, as surfaces request and report it.
export type { RuntimeLifecycleResult, RuntimeRestartAnnouncement } from "./lifecycle/runtime_lifecycle_orchestrator.js";
export type { RuntimeActivity } from "./conversation/session_manager.js";
export { deploymentTargetLabel, type DeploymentStatus, type DeploymentTarget } from "./lifecycle/deployment_service.js";

// Signals, as the webhook receives them and surfaces present them.
export { parseSignalEnvelope, InvalidSignalError, UnknownSignalKindError, UnsupportedSignalVersionError, type RegisteredSignal, type SignalTarget } from "./signals/signal_registry.js";
export type { SignalDispatchResult } from "./signals/signal_dispatcher.js";
export { SignalRouteRateLimitError, type SignalRoute } from "./signals/signal_route_registry.js";
export { THREAD_WATCH_SIGNAL_KIND, type ThreadWatchAgent, type ThreadWatchPayload, type ThreadWatchState } from "./signals/thread_watch_service.js";

export type { SwarmManagerBridge, SwarmManagerHandler } from "../ports/swarm_runtime.js";

export { SwarmManagerService } from "./surface/swarm_manager_service.js";

export { SWARM_MANAGER_INSTRUCTIONS, SWARM_SUBMANAGER_INSTRUCTIONS, SWARM_WORKER_INSTRUCTIONS } from "./surface/swarm_manager_tools.js";
export { BoardSubscriptions } from "./surface/board_subscriptions.js";
export { ConversationAlarms } from "./surface/conversation_alarms.js";
