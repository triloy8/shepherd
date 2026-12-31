import type { AgentCommunication } from "../../shared/protocol/agent_communication.js";

/** One host owns the snapshot. Reads and saves never share mutable state with callers. */
export interface AgentCommunicationStore {
  read(): AgentCommunication;
  save(state: AgentCommunication): void;
}
