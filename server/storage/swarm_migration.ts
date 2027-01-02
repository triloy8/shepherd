import { isDeepStrictEqual } from "node:util";
import { closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAgentCommunication, type AgentCommunication, type AgentMessage } from "../../shared/protocol/agent_communication.js";
import { isSwarmGroup, type SwarmGroup } from "../../shared/protocol/swarm.js";

export function syncDirectory(directory: string) {
  const fd = openSync(directory, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function validate(groups: SwarmGroup[], { messages, waits }: AgentCommunication) {
  const teams = new Map(groups.map(g => [g.id, g]));
  const owners = new Map<string, SwarmGroup>();
  const managers = new Set<string>();
  for (const group of groups) {
    if (group.lifecycle === "active") {
      if (managers.has(group.managerThreadId)) throw Error(`Duplicate active manager in team ${group.id}.`);
      managers.add(group.managerThreadId);
    }
    for (const member of group.members) {
      if (owners.has(member.threadId)) throw Error(`Duplicate worker in team ${group.id}.`);
      owners.set(member.threadId, group);
      for (const receipt of member.dispatches ?? []) {
        if ((receipt.status === "pending") !== (receipt.turnId === null)) throw Error(`Invalid dispatch in team ${group.id}.`);
      }
    }
  }
  for (const group of groups) {
    const parent = owners.get(group.managerThreadId);
    if (parent && (owners.has(parent.managerThreadId) ||
      parent.members.find(m => m.threadId === group.managerThreadId)?.role !== "manager")) {
      throw Error(`Invalid manager relationship for team ${group.id}.`);
    }
  }
  // Retired members and closed teams remain valid historical participants.
  const seen = new Map<string, AgentMessage>();
  const keys = new Set<string>();
  for (const [i, m] of messages.entries()) {
    const team = teams.get(m.groupId);
    const member = (id: string) => team && (team.managerThreadId === id || owners.get(id) === team);
    const request = m.replyTo && seen.get(m.replyTo);
    const key = JSON.stringify([m.from, m.requestId]);
    if (m.receivedAt !== undefined || m.acknowledgment !== undefined || m.acknowledgmentUnavailable !== undefined || keys.has(key) || m.from === m.to || !member(m.from) || !member(m.to) ||
        ((m.kind === "submit" || m.kind === "escalate") && team?.managerThreadId !== m.to) ||
        (m.kind === "reply" ? !request || request.kind !== "request" || request.from !== m.to ||
          request.to !== m.from || request.groupId !== m.groupId : m.replyTo !== undefined)) {
      throw Error(`Invalid message relationship at index ${i} in agent-communication/snapshot.json.`);
    }
    seen.set(m.id, m);
    keys.add(key);
  }
  const waiting = new Set<string>();
  for (const [i, w] of waits.entries()) {
    const request = w.messageId && seen.get(w.messageId);
    if (w.until === "acknowledgment" || waiting.has(w.threadId) || (w.until === "children"
      ? w.messageId !== undefined || teams.get(w.groupId)?.managerThreadId !== w.threadId
      : !request || request.kind !== "request" || request.from !== w.threadId || request.groupId !== w.groupId)) {
      throw Error(`Invalid wait relationship at index ${i} in agent-communication/snapshot.json.`);
    }
    waiting.add(w.threadId);
  }
}

/** Read the old web store only when preparing a new database. Never change its files. */
export function legacyState(directory: string) {
  const files = new Map<string, Buffer>();
  function load(name: string): unknown {
    const file = join(directory, name);
    if (!lstatSync(file).isFile()) throw Error(`Expected a regular file at ${name}.`);
    const bytes = readFileSync(file);
    files.set(name, bytes);
    try { return JSON.parse(bytes.toString("utf8")); }
    catch { throw Error(`Malformed JSON in ${name}.`); }
  }
  const entries = readdirSync(directory);
  const groups = entries.filter(name => /^[A-Za-z0-9_-]{1,64}\.json$/.test(name)).map(name => {
    const group = load(name);
    if (!isSwarmGroup(group) || group.id + ".json" !== name) throw Error(`Invalid swarm record in ${name}.`);
    return group;
  });
  let communication: AgentCommunication = { messages: [], waits: [] };
  if (entries.includes("agent-communication")) {
    const folder = join(directory, "agent-communication");
    if (!lstatSync(folder).isDirectory()) throw Error("Invalid agent-communication directory.");
    if (readdirSync(folder).includes("snapshot.json")) {
      const state = load("agent-communication/snapshot.json");
      if (!isAgentCommunication(state)) throw Error("Invalid agent communication snapshot in agent-communication/snapshot.json.");
      communication = state;
    }
  }
  validate(groups, communication);
  if (files.size) {
    const backup = mkdtempSync(join(directory, "pre-sqlite-"));
    for (const [name, bytes] of files) {
      const path = join(backup, name);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, bytes, { mode: 0o600, flag: "wx", flush: true });
      if (!readFileSync(path).equals(bytes)) throw Error(`Backup verification failed for ${name}.`);
      if (dirname(path) !== backup) syncDirectory(dirname(path));
    }
    syncDirectory(backup);
    syncDirectory(directory);
  }
  return {
    groups, communication,
    verify(saved: SwarmGroup[], exported: AgentCommunication) {
      if (!isDeepStrictEqual(communication, exported) ||
          !isDeepStrictEqual(new Map(groups.map(g => [g.id, g])), new Map(saved.map(g => [g.id, g])))) {
        throw Error("Swarm import did not round-trip. Original files retained.");
      }
      for (const [name, bytes] of files) {
        if (!readFileSync(join(directory, name)).equals(bytes)) throw Error(`Legacy file changed during import: ${name}`);
      }
    },
  };
}
