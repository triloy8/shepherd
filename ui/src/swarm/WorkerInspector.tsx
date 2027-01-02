import { ScheduledWakes } from "../components/ScheduledWakes";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, GitBranch, Network } from "../icons";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import type { ProviderDescriptor } from "../../../shared/protocol/providers";
import { useConversation } from "../use-conversation";
import { Timeline } from "../components/Timeline";
import { Approvals } from "../components/Approvals";
import { explainError, useApi } from "../api";
import { useSwarmApi } from "./api";
import { Logbook } from "../components/Logbook";
import { DirectLinks } from "./CommunicationInspector";
import { SwarmDialog as Modal } from "./SwarmDialog";
import type { Team, Worker } from "./team";

type Action = "add" | "redirect" | "retire";

export function WorkerInspector({ team, worker, conversation, close, subSwarm, focus, openManager }: {
  team: Team; worker?: Worker; focus?: () => void; openManager?: () => void;
  conversation: SurfaceConversation; close: () => void; subSwarm?: ReactNode;
}) {
  const controller = useConversation(conversation);
  const api = useApi(), swarm = useSwarmApi();
  const [model, setModel] = useState<string>();
  useEffect(() => api.observeSettings(conversation.id, settings =>
    setModel(settings?.model.currentModel ?? settings?.effort.model ?? undefined)), [api, conversation.id]);
  const [logbook, showLogbook] = useState(false);
  const [links, showLinks] = useState(false);
  const [action, choose] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState<string>();
  const [notice, report] = useState<string>();
  const [task, setTask] = useState("");
  const [name, setName] = useState("");
  const [provider, setProvider] = useState("");
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [role, setRole] = useState("worker");
  const member = worker?.member;
  const group = worker?.group ?? team.group;
  const root = team.parent ?? team.group;
  const active = controller.chat.activeTurnId;
  const canAct = group.lifecycle === "active" && !member?.retiredAt && root.lifecycle === "active";
  const canAdd = !member || member.role === "manager";
  const adding = action === "add";
  const managed = !!member || !!team.parent;
  const owner = team.parent?.members.find(m => m.threadId === group.managerThreadId);
  const scoped = member ?? owner;
  const scope = member ? group : team.parent;
  useEffect(() => {
    if (!adding) return;
    const abort = new AbortController();
    api.providers(abort.signal).then(({ providers }) => {
      if (abort.signal.aborted) return;
      setProviders(providers);
      setProvider((providers.find(p => p.isDefault) ?? providers[0])?.id ?? "");
    }).catch(e => { if (!abort.signal.aborted) fail(explainError(e)); });
    return () => abort.abort();
  }, [adding, api]);

  async function run(operation: () => Promise<void>) {
    if (busy) return false;
    setBusy(true); fail(undefined); report(undefined);
    try {
      await operation();
      choose(undefined); setTask(""); setName("");
      return true;
    } catch (e) { fail(explainError(e)); return false; }
    finally {
      team.source.roster.refresh();
      void controller.refresh();
      setBusy(false);
    }
  }

  // Only an active manager can install watches and dispatch turns. Send an
  // explicit user request to the visible root conversation, never to a worker.
  async function requestManager(instruction: string) {
    const manager = await swarm.open(root.id, root.managerThreadId);
    await api.send(manager.id, instruction);
    report("Request sent to the manager. Check the conversation for the outcome.");
  }
  async function submit() {
    if (action === "retire" && worker) {
      if (worker.member.role === "manager") {
        await requestManager(`Please retire sub-manager ${worker.name} (${worker.id}) and its team when idle.`);
      } else {
        await swarm.worker(group, worker.id, "retire");
        close();
      }
    } else if (adding) {
      if (managed) {
        await requestManager(`Please ask sub-manager ${conversation.threadId} to delegate a new worker named ${name.trim()} using provider ${provider}. Assignment\n${task.trim()}`);
      } else {
        const { group: updated } = await swarm.add(group, name.trim(), task.trim(), provider, role);
        const added = updated.members.find(m => !group.members.some(previous => previous.threadId === m.threadId));
        if (!added) throw new Error("The new worker could not be identified. Refresh the team before retrying.");
        report(`${added.name} added. The assignment is saved. Delivery has not been confirmed.`);
        await requestManager(`Please dispatch the saved assignment to the new ${role} ${added.name} (${added.threadId}) using swarm_send, after installing the team watches. Assignment\n${task.trim()}`);
      }
    } else if (action === "redirect" && worker) {
      const via = group === root ? "" : ` via sub-manager ${group.managerThreadId}`;
      await requestManager(`Please send these instructions to ${worker.name} (${worker.id})${via} when idle.\n${task.trim()}`);
    }
  }
  return <Modal title={member?.name ?? team.title} close={close} inspector>
    <div className="worker-inspector">
      <div className="worker-identity">
        <div><p className="swarm-eyebrow">{worker?.agent ?? "Manager"} · {team.source.device.name} · {worker?.status ?? team.status}</p>
          <p className="swarm-caption">{group.name} · {group.project}{model && " · " + model}</p>
          {member && <p className="swarm-caption">Managed by {team.workers.find(w => w.id === group.managerThreadId)?.name ?? team.title}</p>}
          {active && <details className="swarm-caption"><summary>Active turn</summary>{active}</details>}
          <p>{member ? member.assignment || "No assignment recorded." : group.project}</p>
          {worker && worker.task !== member?.assignment && <p className="swarm-caption">{worker.task}</p>}
        </div>
        {subSwarm}
      </div>
      <div className="swarmActions">
        <button className="button-secondary" onClick={() => showLinks(true)}>Direct links</button>
        <button className="button-secondary" onClick={() => showLogbook(true)}>Logbook</button>
        {logbook && <Logbook readOnly key={conversation.id} conversation={conversation} close={() => showLogbook(false)} />}
        {links && <DirectLinks id={conversation.id} close={() => showLinks(false)} />}
        {openManager && <button className="button-secondary" onClick={openManager}>{managed ? "Open manager conversation" : "Open conversation"} <ArrowUpRight size={16}/></button>}
        {focus && <button className="button-secondary" onClick={focus}><Network size={16}/> Focus swarm</button>}
      </div>
      {canAct && <ScheduledWakes id={conversation.id}
        worker={scoped && scope ? { group: scope, threadId: scoped.threadId } : undefined} />}
      {member && <p className="swarm-caption">Inspecting this worker keeps the main composer addressed to the manager.</p>}
      {(controller.error || controller.chat.error || error) && <p className="notice" role="alert">{error || controller.error || controller.chat.error}</p>}
      {notice && <p role="status">{notice}</p>}
      {canAct && <>
        <Approvals approvals={controller.approvals} busy={busy || controller.busy}
          decide={(approvalId, decision, answers) => scoped && scope
            ? run(async () => { await swarm.worker(scope, scoped.threadId, "decide", { approvalId, decision, answers }); })
            : controller.decide(approvalId, decision, answers)} />
        <div className="swarmActions">
          {canAdd && <button className="button-secondary" disabled={busy} onClick={() => choose("add")}><GitBranch size={16}/> Add worker</button>}
          {worker && <button className="button-secondary" disabled={busy} onClick={() => choose("redirect")}>Redirect</button>}
          {active && controller.capabilities?.interrupt && scoped && scope && <button className="button-secondary" disabled={busy}
            onClick={() => void run(async () => { await swarm.worker(scope, scoped.threadId, "interrupt", { turnId: active }); report("Interrupt requested."); })}>Interrupt</button>}
          {worker && !active && !controller.approvals.length && <button className="button-secondary" disabled={busy}
            onClick={() => choose("retire")}>Retire worker</button>}
        </div>
        {action && <form className="swarmForm" onSubmit={e => { e.preventDefault(); void run(submit); }}>
          {adding && <>
            <label>Worker name<input required value={name} maxLength={80} onChange={e => setName(e.target.value)}/></label>
            <label>Worker agent<select required value={provider} onChange={e => setProvider(e.target.value)}>
              {providers.map(p => <option value={p.id} key={p.id}>{p.displayName}</option>)}
            </select></label>
            {!managed && <label>Role<select value={role} onChange={e => setRole(e.target.value)}>
              <option value="worker">Worker</option><option value="manager">Manager</option>
            </select></label>}
          </>}
          {action !== "retire" ? <>
            <label>{adding ? "Assignment" : "New instructions"}<textarea required rows={3} value={task} maxLength={4096} onChange={e => setTask(e.target.value)} /></label>
            <p className="swarm-caption">{adding && !managed ? "Adds the worker and asks the manager to dispatch the assignment." : "Sends a request to the manager conversation."}</p>
          </> : <p>{member?.role === "manager" ? "Ask the manager to retire this sub-manager and its team?" : "Retire this worker? It will remain available for inspection."}</p>}
          <div className="swarmActions">
            <button type="button" className="button-secondary" disabled={busy} onClick={() => choose(undefined)}>Cancel</button>
            <button className="button-primary" disabled={busy || (adding && (!name.trim() || !provider)) || (action !== "retire" && !task.trim())}>
              {adding ? "Delegate" : action === "redirect" ? "Send instructions" : "Confirm retirement"}
            </button>
          </div>
        </form>}
      </>}
      <div className="chat-scroll worker-history">
        {controller.historyCursor && <button className="button-secondary" disabled={controller.loadingHistory} onClick={() => void controller.loadOlder()}>Load earlier messages</button>}
        <Timeline chat={controller.chat} onReload={controller.recoverHistory} />
        {!controller.chat.messages.length && <p className="swarm-caption">No messages loaded yet.</p>}
      </div>
    </div>
  </Modal>;
}
