import { useEffect, useRef, useState } from "react";
import type { AgentCommunication, Contact, ExchangeQuery } from "../../../shared/protocol/agent_communication";
import type { SwarmGroup } from "../../../shared/protocol/swarm";
import { explainError, useApi } from "../api";
import { SwarmDialog } from "./SwarmDialog";
import type { Team } from "./team";

type Client = ReturnType<typeof useApi>;
export type Exchange = { team: string; group: string; pair: [string, string] };
type Page = AgentCommunication & { link?: Contact };
type Message = AgentCommunication["messages"][number];

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value} title={value}>{new Date(value).toLocaleString()}</time>;
}

// Bind results to the device client as well as the URL. Never display a previous
// conversation's data while switching routes or after a failed access check.
function useRead<T>(client: Client, url: string, version?: unknown) {
  const [result, set] = useState<{ client: Client; url: string; version: unknown; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    client.request<T>(url, "GET", undefined, abort.signal).then(data => {
      if (!abort.signal.aborted) set({ client, url, version, data });
    }).catch(error => {
      if (!abort.signal.aborted) set({ client, url, version, error: explainError(error) });
    });
    return () => abort.abort();
  }, [client, url, version]);
  return result && result.client === client && result.url === url && result.version === version ? result : undefined;
}

function Transfer({ link }: { link: Contact }) {
  const t = link.transfer;
  if (!t) return null;
  return <p className="transferNote">{t.count} pending transfer{t.count === 1 ? "" : "s"} · {t.kind}
    {t.attempts ? <> · {t.attempts} {t.attempts === 1 ? "attempt" : "attempts"} · Retry after <Timestamp value={new Date(t.retryAt).toISOString()} /></> : " · Queued"}
  </p>;
}

function RecordCard({ message: m, name, trace, link }: {
  message: Message; name: (id: string) => string; trace?: (id: string) => void; link?: Contact;
}) {
  const request = m.kind === "request" ? m.id : m.replyTo;
  const remote = link?.crossDevice && m.from === "self";
  return <li>
    <div className="messageRoute">
      <strong><bdi>{name(m.from)}</bdi> to <bdi>{name(m.to)}</bdi></strong>
      <span>{m.kind} · {m.delivery}</span>
    </div>
    <p dir="auto">{m.body}</p>
    <div className="receiptSteps">
      <span>Created <Timestamp value={m.createdAt} /></span>
      {m.receivedAt && <span>Received <Timestamp value={m.receivedAt} /></span>}
      {m.deliveredAt ? <span>Delivered <Timestamp value={m.deliveredAt} /></span>
        : <span className="unresolved">{m.kind === "submit" ? "Unread submission"
          : remote && !m.receivedAt ? "Awaiting device receipt" : "Delivery pending"}</span>}
      {m.acknowledgedAt ? <span>Acknowledged <Timestamp value={m.acknowledgedAt} /></span>
        : m.acknowledgment && <span className="unresolved">{m.acknowledgmentUnavailable
          ? "Acknowledgment unavailable · " + m.acknowledgmentUnavailable : "Acknowledgment pending"}</span>}
    </div>
    <details className="peerIdentity"><summary>Message details</summary>
      <div>Message ID · {m.id}</div>
      <div>Sender request ID · {m.requestId}</div>
      {m.replyTo && <div>Reply to · {m.replyTo}</div>}
    </details>
    {trace && request && <button className="exchangeAction" onClick={() => trace(request)}>
      {m.replyTo ? "View original request and replies" : m.replies === 0 ? "No reply recorded · View request"
        : m.replies ? `View ${m.replies} ${m.replies === 1 ? "reply" : "replies"}` : "View replies"}
    </button>}
  </li>;
}

function History({ client, path, initial, name, pair }: {
  client: Client; path: string; initial?: AgentCommunication; name: (id: string) => string; pair?: [string, string];
}) {
  const [trail, move] = useState<ExchangeQuery[]>([{}]);
  const [revision, refresh] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const { before, request } = trail.at(-1)!;
  const params = new URLSearchParams();
  if (pair) { params.set("a", pair[0]); params.set("b", pair[1]); }
  if (before) params.set("before", before);
  if (request) params.set("request", request);
  const live = initial && !pair && !before && !request;
  const url = live ? "" : path + (path.includes("?") ? "&" : "?") + params;
  const result = useRead<Page>(client, url, url && initial ? JSON.stringify([revision, initial.waits,
    initial.messages.map(m => [m.id, m.deliveredAt, m.acknowledgedAt, m.acknowledgmentUnavailable])]) : revision);
  const page: Page | undefined = live ? initial : result?.data;
  function navigate(next: ExchangeQuery[]) {
    move(next);
    top.current?.focus();
    top.current?.scrollIntoView({ block: "start" });
  }
  const trace = (id: string) => navigate([...trail, { request: id }]);
  const messages = page?.messages ?? [];
  const waits = page?.waits.filter(w => request ? w.messageId === request : !pair || messages.some(m => m.id === w.messageId));
  return <div ref={top} tabIndex={-1}>
    <div className="exchangeToolbar">
      {trail.length > 1 && <button className="exchangeAction" onClick={() => navigate(trail.slice(0, -1))}>← Back</button>}
      <small role="status">{!page ? result?.error ?? "Loading messages…" : request ? "Request and replies"
        : before ? "Earlier messages" : page.before ? "Latest 100 messages · Partial history" : `${messages.length} ${messages.length === 1 ? "message" : "messages"}`}</small>
      {!live && <button className="exchangeAction" onClick={() => refresh(revision + 1)}>Refresh</button>}
    </div>
    {page?.link && <Transfer link={page.link} />}
    {!!waits?.length && <ul aria-label="Active waits">
      {waits.map(wait => {
        const original = page?.request ?? messages.find(m => m.id === wait.messageId);
        return <li key={wait.threadId}>
          <strong>{name(wait.threadId)}</strong> waiting for {wait.until === "children" ? "child agents"
            : wait.until === "acknowledgment" ? "an acknowledgment"
            : original ? "a reply from " + name(original.to) : "a reply"}
          <small>Since <Timestamp value={wait.createdAt} /></small>
          {!request && wait.until === "reply" && wait.messageId && <button className="exchangeAction" onClick={() => trace(wait.messageId!)}>View request</button>}
        </li>;
      })}
    </ul>}
    {page && <ol aria-label={request ? "Request then replies, newest replies first" : "Messages, newest first"}>
      {page.request && <RecordCard message={page.request} name={name} link={page.link} />}
      {[...messages].reverse().map(m => <RecordCard key={m.id} message={m} name={name} link={page.link} trace={request ? undefined : trace} />)}
    </ol>}
    {page && !messages.length && <p>{request ? "No replies recorded." : "No messages yet."}</p>}
    {page?.before && <button className="exchangeAction" onClick={() => navigate([...trail, { request, before: page.before }])}>Older {request ? "replies" : "messages"} ↓</button>}
  </div>;
}

function GroupCommunication({ team, group, pair }: { team: Team; group: SwarmGroup; pair?: [string, string] }) {
  const detail = team.source.state.details.get(group.id);
  const communication = detail?.snapshot?.communication;
  const names = new Map(group.members.map(m => [m.threadId, m.name + (m.retiredAt ? " (retired)" : "")]));
  const manager = (team.parent ?? team.group).members.find(m => m.threadId === group.managerThreadId);
  names.set(group.managerThreadId, manager ? manager.name + " (manager)" : "Manager");
  const name = (id: string) => names.get(id) ?? id;
  const [selected, select] = useState(pair ? JSON.stringify(pair.slice().sort()) : "");
  const pairs = new Set((communication?.messages ?? []).map(m => JSON.stringify([m.from, m.to].sort())));
  if (selected) pairs.add(selected);
  const chosen: [string, string] | undefined = selected ? JSON.parse(selected) : undefined;
  const decisions = [detail?.snapshot?.manager, ...detail?.snapshot?.workers ?? []].filter(o => o?.pendingApprovals);
  return <section>
    <h3>{team.title}{group !== team.group && " / " + group.name} <small>· {team.source.device.name}</small></h3>
    {!communication ? <p role="status">{detail ? "Communication unavailable." : "Loading communication…"}</p> : <>
      {!chosen && decisions.map(o => <p key={o!.threadId} className="transferNote">{name(o!.threadId)} · {o!.pendingApprovals} pending {o!.pendingApprovals === 1 ? "decision" : "decisions"}</p>)}
      {!!pairs.size && <label className="exchangePicker">Exchange
        <select value={selected} onChange={e => select(e.target.value)}>
          <option value="">All participants</option>
          {[...pairs].map(key => <option key={key} value={key}>{JSON.parse(key).map(name).join(" ↔ ")}</option>)}
        </select>
      </label>}
      {chosen && <small>{communication.teamContact && chosen.every(id => id === group.managerThreadId || group.members.some(m => m.threadId === id && !m.retiredAt))
        ? "Contact allowed · Same team" : "Historical exchange · Contact unavailable"}</small>}
      <History key={selected} client={team.source.client} path={`/swarms/${encodeURIComponent(group.id)}/messages`} initial={communication} name={name} pair={chosen} />
    </>}
  </section>;
}

export function CommunicationInspector({ teams, exchange, back }: { teams: Team[]; exchange?: Exchange; back?: () => void }) {
  return <div className="swarmCommunication" role="region" aria-label="Agent communication" tabIndex={0}>
    {exchange && <button autoFocus className="exchangeAction" onClick={back}>← Back to graph</button>}
    {exchange && !teams.some(team => team.key === exchange.team && team.branch.some(g => g.id === exchange.group)) &&
      <p role="status">Exchange unavailable in this view.</p>}
    {teams.flatMap(team => team.branch.map(group =>
      (!exchange || (exchange.team === team.key && exchange.group === group.id)) &&
      <GroupCommunication key={JSON.stringify([team.key, group.id])} team={team} group={group} pair={exchange?.pair} />))}
  </div>;
}

export function DirectLinks({ id, close }: { id: string; close: () => void }) {
  const client = useApi();
  const [selected, select] = useState<Contact>();
  const [revision, refresh] = useState(0);
  const path = `/conversations/${encodeURIComponent(id)}/links`;
  const result = useRead<{ links: Contact[] }>(client, selected ? "" : path, revision);
  return <SwarmDialog title="Direct links" close={close} inspector>
    <div className="swarmCommunication"><section>
      {selected ? <>
        <button autoFocus className="exchangeAction" onClick={() => { select(undefined); refresh(revision + 1); }}>← All links</button>
        <h3>{selected.peerProject} · {selected.peer.deviceId}</h3>
        <details className="peerIdentity"><summary>Conversation ID</summary>{selected.peer.threadId}</details>
        <History client={client} path={path + "?link=" + encodeURIComponent(selected.linkId)} name={id => id === "self" ? "This conversation" : "Peer"} />
      </> : <>
        <div className="exchangeToolbar"><small>Read only · No messages marked delivered</small>
          <button className="exchangeAction" onClick={() => refresh(revision + 1)}>Refresh</button></div>
        {!result ? <p role="status">Loading links…</p> : result.error ? <p role="alert">{result.error}</p> :
          !result.data?.links.length ? <p>No direct links.</p> : <ul>{result.data.links.map(link =>
            <li key={link.linkId}>
              <strong>{link.peerProject} · {link.peer.deviceId}</strong>
              <details className="peerIdentity"><summary>Conversation ID · {link.peer.threadId.slice(-12)}</summary>{link.peer.threadId}</details>
              <Transfer link={link} />
              {link.status === "active" ? <button className="exchangeAction" onClick={() => select(link)}>View exchange →</button>
                : <p>{link.status === "suspended" ? "Link suspended" : link.incoming ? "Invitation received" : "Invitation sent"}</p>}
            </li>)}</ul>}
      </>}
    </section></div>
  </SwarmDialog>;
}
