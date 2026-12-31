import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAgentCommunication, type AgentCommunication } from "../../shared/protocol/agent_communication.js";
import type { AgentCommunicationStore } from "../ports/agent_communication_store.js";

function validated(state: unknown): AgentCommunication {
  if (!isAgentCommunication(state)) throw new Error("Invalid agent communication snapshot.");
  return state;
}

export class FileAgentCommunicationStore implements AgentCommunicationStore {
  private readonly directory: string;
  private readonly file: string;

  constructor(directory: string) {
    // FileSwarmStore treats top-level JSON files as group records.
    this.directory = join(directory, "agent-communication");
    this.file = join(this.directory, "snapshot.json");
  }

  read(): AgentCommunication {
    let data: string;
    try {
      data = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { messages: [], waits: [] };
      throw error;
    }
    return validated(JSON.parse(data));
  }

  save(state: AgentCommunication): void {
    const data = JSON.stringify(validated(state));
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${data}\n`, { mode: 0o600, flag: "wx" });
      renameSync(temporary, this.file);
    } finally {
      try { unlinkSync(temporary); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
}

export class MemoryAgentCommunicationStore implements AgentCommunicationStore {
  private state: AgentCommunication = { messages: [], waits: [] };

  read(): AgentCommunication {
    return structuredClone(this.state);
  }

  save(state: AgentCommunication): void {
    this.state = structuredClone(validated(state));
  }
}
