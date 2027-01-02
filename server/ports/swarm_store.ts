import type { SwarmGroup } from "../../shared/protocol/swarm.js";

export interface SwarmStore {
  readonly alarms: import("./conversation_alarms.js").AlarmStore;
  readonly watches: import("./project_board.js").BoardWatchStore;
  readonly communication: import("./agent_communication_store.js").AgentCommunicationStore;
  close(): void;
  list(): SwarmGroup[];
  read(id: string): SwarmGroup | null;
  /** Compare the persisted revision; null means the record must not exist. */
  save(group: SwarmGroup, expectedRevision: number | null): void;
}
