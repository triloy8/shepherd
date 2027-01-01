import type { SwarmGroup } from "../../../shared/protocol/swarm";
import type { Team } from "./team";

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value} title={value}>{new Date(value).toLocaleString()}</time>;
}

function GroupCommunication({ team, group }: { team: Team; group: SwarmGroup }) {
  const detail = team.source.state.details.get(group.id);
  const communication = detail?.snapshot?.communication;
  const names = new Map(group.members.map(member => [member.threadId, member.name]));
  const manager = (team.parent ?? team.group).members.find(member => member.threadId === group.managerThreadId);
  names.set(group.managerThreadId, manager ? manager.name + " (manager)" : "Manager");
  const name = (id: string) => names.get(id) ?? id;
  const messages = communication?.messages ?? [];
  const waits = communication?.waits ?? [];

  return <section>
    <h3>{team.title}{group !== team.group && " / " + group.name} <small>· {team.source.device.name}</small></h3>
    {!communication ? <p role="status">{detail ? "Communication unavailable." : "Loading communication…"}</p> : <>
      {waits.length > 0 && <ul aria-label="Active waits">
        {waits.map(wait => {
          const request = messages.find(message => message.id === wait.messageId);
          return <li key={wait.threadId}>
            <strong>{name(wait.threadId)}</strong> waiting for {wait.until === "children" ? "child agents"
              : wait.until === "acknowledgment" ? "an acknowledgment"
              : request ? "a reply from " + name(request.to) : "a reply"}
            <small>Since <Timestamp value={wait.createdAt} /></small>
          </li>;
        })}
      </ul>}
      {!messages.length ? <p>No messages yet.</p> : <ol aria-label="Messages, newest first">
        {[...messages].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(message =>
          <li key={message.id}>
            <div className="messageRoute">
              <strong><bdi>{name(message.from)}</bdi> to <bdi>{name(message.to)}</bdi></strong>
              <span>{message.kind} · {message.delivery}</span>
            </div>
            <p dir="auto">{message.body}</p>
            <small>Created <Timestamp value={message.createdAt} />
              {message.deliveredAt && <> · Delivered <Timestamp value={message.deliveredAt} /></>}
              {message.acknowledgedAt ? <> · Acknowledged <Timestamp value={message.acknowledgedAt} /></>
                : message.acknowledgment && (message.acknowledgmentUnavailable
                  ? " · Acknowledgment unavailable · " + message.acknowledgmentUnavailable : " · Acknowledgment pending")}
            </small>
          </li>)}
      </ol>}
    </>}
  </section>;
}

export function CommunicationInspector({ teams }: { teams: Team[] }) {
  return <div className="swarmCommunication" role="region" aria-label="Agent communication" tabIndex={0}>
    {teams.flatMap(team => team.branch.map(group =>
      <GroupCommunication key={JSON.stringify([team.key, group.id])} team={team} group={group} />))}
  </div>;
}
