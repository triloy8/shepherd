import type { ReactNode } from "react";
import { Network } from "../icons";
import type { SwarmMember, SwarmGroup } from "../../../shared/protocol/swarm";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import { useConversation } from "../use-conversation";
import { Timeline } from "../components/Timeline";
import { SwarmDialog as Modal } from "./SwarmDialog";

export function WorkerInspector({ group, member, conversation, close, subSwarm, focus }: {
  group: SwarmGroup; member?: SwarmMember; focus?: () => void; conversation: SurfaceConversation; close: () => void; subSwarm?: ReactNode }) {
  const controller = useConversation(conversation);
  return <Modal title={member?.name ?? group.name} close={close} inspector>
    <div className="worker-inspector">
      <div className="worker-identity"><div><p className="swarm-eyebrow">{!member || member.role === "manager" ? "Manager conversation" : "Worker conversation"}</p><p>{member ? member.assignment || "No assignment recorded." : group.project}</p></div>{subSwarm}</div>
      {focus && <button className="button-secondary" onClick={focus}><Network size={16}/> Focus swarm</button>}
      {member && <p className="swarm-caption">Inspecting this worker keeps the main composer addressed to the manager.</p>}
      {(controller.error || controller.chat.error) && <p className="notice" role="alert">{controller.error || controller.chat.error}</p>}
      {member && controller.approvals.length > 0 && <p className="swarm-caption">This worker needs a decision. Your manager can bring it into the conversation.</p>}
      <div className="chat-scroll worker-history">
        {controller.historyCursor && <button className="button-secondary" disabled={controller.loadingHistory} onClick={() => void controller.loadOlder()}>Load earlier messages</button>}
        <Timeline chat={controller.chat} onReload={controller.recoverHistory} />
        {!controller.chat.messages.length && <p className="swarm-caption">No messages loaded yet.</p>}
      </div>
    </div>
  </Modal>;
}
