import {
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { Minus, Plus, Scan, Network } from "../icons";
import type { Exchange } from "./CommunicationInspector";
import { tone, type Team, type Worker, type PickAgent } from "./team";

type Node = { contacts?: Set<string>; worker?: Worker; x: number; y: number; parent?: Node };
const gap = 176,
  step = 119,
  nodeHeight = 76,
  stackedWidth = 242,
  indent = 36,
  rowStep = nodeHeight + 16;
export function swarmTree(team: Team) {
  const children = new Map<string, Worker[]>();
  for (const worker of team.workers) {
    if (!children.has(worker.group.managerThreadId)) children.set(worker.group.managerThreadId, []);
    children.get(worker.group.managerThreadId)!.push(worker);
  }
  const nodes: Node[] = [];
  let leaves = 0,
    depth = 0;
  function add(worker?: Worker, parent?: Node) {
    const n: Node = { worker, parent, x: 0, y: parent ? parent.y + step : 0 };
    nodes.push(n);
    depth = Math.max(depth, n.y);
    const start = leaves;
    for (const child of children.get(worker?.id ?? team.group.managerThreadId) ?? []) add(child, n);
    if (start === leaves) leaves++;
    n.x = ((start + leaves) * gap) / 2;
  }
  add();
  const width = Math.max(266, leaves * gap);
  for (const n of nodes) n.x += (width - leaves * gap) / 2;
  const byId = new Map(nodes.map(node => [node.worker?.id, node]));
  const peers = new Map<string, [Node, Node]>();
  for (const group of team.branch) {
    const snapshot = team.source.state.details.get(group.id)?.snapshot;
    for (const { from, to } of snapshot?.communication?.messages ?? []) {
      const a = byId.get(from), b = byId.get(to);
      if (a?.worker && b?.worker && a !== b && a.parent === b.parent) {
        (a.contacts ??= new Set()).add(b.worker.name);
        (b.contacts ??= new Set()).add(a.worker.name);
        peers.set(JSON.stringify([from, to].sort()), [a, b]);
      }
    }
  }
  return { team, nodes, peers: [...peers.values()], width, height: depth + nodeHeight };
}
function peerPath(a: Node, b: Node, stacked: boolean, width: number, index: number) {
  if (stacked) {
    const x = a.x + stackedWidth / 2, y = a.y + nodeHeight / 2;
    const end = b.y + nodeHeight / 2;
    const lane = width + 5 + (index % 4) * 4;
    return `M${x} ${y} H${lane} V${end} H${x}`;
  }
  const bend = a.y - 28;
  return `M${a.x + 24} ${a.y} C${a.x + 24} ${bend} ${b.x + 24} ${bend} ${b.x + 24} ${b.y}`;
}
function arrange(teams: Team[], width: number, height: number) {
  const trees = teams.map(swarmTree);
  // A wide row of siblings gets illegible on a phone. Compare the fit of a
  // depth-first vertical tree, keeping each subtree together under its parent.
  if (trees.length === 1 && width < height) {
    const t = trees[0];
    const stackWidth = stackedWidth + indent * ((t.height - nodeHeight) / step);
    const stackHeight = (t.nodes.length - 1) * rowStep + nodeHeight;
    const fit = (w: number, h: number) => Math.min((width - 12) / (w + 20), (height - 24) / h);
    const scale = fit(stackWidth, stackHeight);
    if (scale > fit(t.width, t.height)) {
      t.nodes.forEach((node, i) => {
        node.x = stackedWidth / 2 + indent * (node.y / step);
        node.y = i * rowStep;
      });
      return { stacked: true, scale, width: stackWidth + 40, height: stackHeight,
        clusters: [{ ...t, x: 20, y: 0, width: stackWidth, height: stackHeight }] };
    }
  }
  // Choose the grid with the largest readable fit. Centre short trees in their row.
  let best = {
    scale: 0,
    width: 0,
    height: 0,
    clusters: [] as (ReturnType<typeof swarmTree> & { x: number; y: number })[],
  };
  const w = Math.max(...trees.map((t) => t.width)) + 40;
  for (let columns = 1; columns <= trees.length; columns++) {
    const clusters: typeof best.clusters = [];
    let y = 0;
    for (let i = 0; i < trees.length; i += columns) {
      const row = trees.slice(i, i + columns),
        h = Math.max(...row.map((t) => t.height));
      row.forEach((t, j) =>
        clusters.push({
          ...t,
          x: ((columns - row.length) * w) / 2 + j * w + (w - t.width) / 2,
          y: y + (h - t.height) / 2,
        }),
      );
      y += h + 44;
    }
    const scale = Math.min(
      (width - 12) / (columns * w - 20),
      (height - 24) / (y - 44),
    );
    if (scale > best.scale)
      best = { scale, width: columns * w, height: y - 44, clusters };
    if ((width - 12) / ((columns + 1) * w - 20) <= best.scale) break;
  }
  return { ...best, stacked: false };
}
type Point = { x: number; y: number };
type Camera = Point & { scale: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const centre = (a: Point, b: Point) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});
const zoom = (cam: Camera, at: Point, factor: number, to = at) => {
  const scale = Math.min(2.4, Math.max(0.25, cam.scale * factor));
  return {
    scale,
    x: to.x + ((cam.x - at.x) * scale) / cam.scale,
    y: to.y + ((cam.y - at.y) * scale) / cam.scale,
  };
};
export function SwarmGraph({ teams, pick, focus, inspect }: {
  teams: Team[];
  pick: PickAgent;
  inspect: (exchange: Exchange) => void;
  focus: (id: string) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [showPeers, setShowPeers] = useState(true);
  const [manual, set] = useState<Camera>();
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      resize({ width, height });
      set(undefined);
    });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  const { width, height: h } = size;
  const layout = useMemo(() => arrange(teams, width, h), [teams, width, h]);
  const scale = Math.min(1.17, Math.max(0.01, layout.scale));
  const fit = {
    scale,
    x: (width - layout.width * scale) / 2,
    y: (h - layout.height * scale) / 2,
  };
  const cam = manual ?? fit;
  const mid = { x: width / 2, y: h / 2 };
  const summary = teams.length > 1 && cam.scale < 0.63;
  function local(e: { clientX: number; clientY: number }) {
    const rect = frame.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const map = pointers.current,
      old = map.get(e.pointerId);
    if (!old || (summary && map.size === 1)) return;
    const next = local(e);
    if (!dragged.current && distance(old, next) < 5) return;
    dragged.current = true;
    if (!e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.setPointerCapture(e.pointerId);
    const other = [...map.entries()].find(([id]) => id !== e.pointerId)?.[1];
    map.set(e.pointerId, next);
    set((prev) =>
      other
        ? zoom(
            prev ?? fit,
            centre(old, other),
            distance(next, other) / Math.max(1, distance(old, other)),
            centre(next, other),
          )
        : zoom(prev ?? fit, old, 1, next),
    );
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId);
  }
  function adjust(factor: number) {
    set(zoom(cam, mid, summary ? Math.max(factor, 0.8 / cam.scale) : factor));
  }
  return (
    <div className="mapShell">
      {layout.clusters.some(c => c.peers.length) && <div className="mapLegend">
        <span>Delegation</span>
        <button disabled={summary} aria-pressed={showPeers} onClick={() => setShowPeers(!showPeers)}>Recent peer messages</button>
      </div>}
      <div
        className={"mapFrame" + (summary ? " folded" : "")}
        ref={frame}
        role="region"
        aria-label="Swarm graph"
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button !== 0 || pointers.current.size >= 2) return;
          if (!pointers.current.size) dragged.current = false;
          else dragged.current = true;
          pointers.current.set(e.pointerId, local(e));
        }}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={(e) => {
          if (e.target === e.currentTarget) release(e);
        }}
        onPointerLeave={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) release(e);
        }}
        onClickCapture={(e) => {
          if (dragged.current && e.detail) e.stopPropagation();
        }}
        onWheel={(e) => {
          if (!summary) {
            const point = local(e);
            set((prev) =>
              zoom(prev ?? fit, point, Math.exp(-e.deltaY * 0.002)),
            );
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "+" || e.key === "=") adjust(1.25);
          if (e.key === "-") adjust(0.8);
          if (e.key === "0") set(undefined);
        }}
      >
        {summary ? (
          <div className="mapSummaries">
            {teams.map(({ key, source, group, title, activity, workers }) => (
              <button key={key} onClick={() => focus(key)}>
                <Network />
                <span>
                  {title}
                  <small>{source.device.name} · {group.project} · {workers.length} workers</small>
                </span>
                <small>{activity.status}</small>
              </button>
            ))}
          </div>
        ) : (
          <div
            className={layout.stacked ? "mapWorld stacked" : "mapWorld"}
            style={{
              width: layout.width,
              height: layout.height,
              transform:
                "translate(" +
                cam.x +
                "px," +
                cam.y +
                "px) scale(" +
                cam.scale +
                ")",
            }}
          >
            {layout.clusters.map(
              ({ team, nodes, peers, x, y, width, height: treeHeight }) => {
                const { group } = team;
                return (
                  <div
                    key={team.key}
                    className="cluster"
                    style={{ left: x, top: y, width, height: treeHeight }}
                  >
                    <svg
                      className="wires"
                      width={width}
                      height={treeHeight}
                      aria-label="Team connections"
                    >
                      {nodes.map(({ worker, x, y, parent }) => {
                        if (!parent || !worker) return null;
                        const from = parent.y + nodeHeight - 2,
                          dy = (y - from) * 0.55;
                        const left = x - stackedWidth / 2;
                        const midY = y + nodeHeight / 2;
                        const path = layout.stacked
                          ? `M${left - indent / 2} ${from} V${midY - 10} Q${left - indent / 2} ${midY} ${left - indent / 2 + 10} ${midY} H${left + 2}`
                          : `M${parent.x} ${from} C${parent.x} ${from + dy} ${x} ${y - dy} ${x} ${y + 2}`;
                        return (
                          <g
                            key={worker.id}
                            className={tone(
                              worker.pending ? "Needs a decision" : worker.status,
                            )}
                          >
                            <path d={path} />
                            <path
                              className="signal"
                              key={worker.status}
                              d={path}
                              pathLength={1}
                            />
                          </g>
                        );
                      })}
                      {showPeers && peers.map(([a, b], index) => {
                        const first = a.worker!, second = b.worker!;
                        const pair: [string, string] = [first.id, second.id];
                        const open = () => inspect({ team: team.key, group: first.group.id, pair });
                        const path = peerPath(a, b, layout.stacked, width, index);
                        const label = `Messages between ${first.name} and ${second.name} in ${team.title} on ${team.source.device.name}`;
                        return <g key={JSON.stringify(pair)} role="button" aria-label={label} tabIndex={0} className="peerExchange"
                          onClick={open} onKeyDown={event => {
                            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
                          }}>
                          <title>{label}</title>
                          <path className="peerHit" d={path} />
                          <path className="peerWire" d={path} />
                        </g>;
                      })}
                    </svg>
                    {nodes.map(({ worker, x, y, contacts }) => {
                      const id = worker?.id ?? group.managerThreadId;
                      const status = worker?.status ?? team.status;
                      const name = worker?.name ?? team.title;
                      const peerInfo = showPeers && contacts ? "Recent peer messages with " + [...contacts].join(", ") : undefined;
                      const detail = worker?.task ?? group.project;
                      return (
                        <button
                          key={id}
                          style={{ left: x, top: y, width: layout.stacked ? stackedWidth : undefined }}
                          className={
                            "agentNode " +
                            tone(status) +
                            (worker ? "" : " rootNode")
                          }
                          title={[name, status, detail, peerInfo].filter(Boolean).join(" · ")}
                          aria-description={peerInfo}
                          onClick={() => pick(team, worker)}
                          onFocus={(e) => {
                            if (!e.currentTarget.matches(":focus-visible"))
                              return;
                            const el = frame.current!;
                            el.scrollTop = el.scrollLeft = 0;
                            const cx =
                                cam.x +
                                (x +
                                  e.currentTarget.parentElement!.offsetLeft) *
                                  cam.scale,
                              cy =
                                cam.y +
                                (y +
                                  nodeHeight / 2 +
                                  e.currentTarget.parentElement!.offsetTop) *
                                  cam.scale;
                            if (
                              cx < 80 ||
                              cy < 40 ||
                              cx > size.width - 80 ||
                              cy > h - 40
                            )
                              set({
                                ...cam,
                                x: cam.x + mid.x - cx,
                                y: cam.y + mid.y - cy,
                              });
                          }}
                        >
                          <span className="nodeInfo">
                            {!worker && <Network />}
                            <span>{worker?.agent ?? team.source.device.name}</span>
                            <small>
                              <i />
                              {status}
                            </small>
                          </span>
                          <strong>{name}</strong>
                          {!worker && (
                            <span className="nodeMeta">
                              {group.project} · {team.workers.length}{" "}
                              {team.workers.length === 1
                                ? "worker"
                                : "workers"}
                              {team.pending.length > 0 &&
                                " · " + team.pending.length + " pending"}
                            </span>
                          )}
                          {worker && (
                            <span className="nodeMeta">{worker.pending ? "Worker needs a decision" : detail}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              },
            )}
          </div>
        )}
      </div>
      <div className="zoomPad">
        <button
          aria-label="Zoom out"
          disabled={summary}
          onClick={() => adjust(0.8)}
        >
          <Minus />
        </button>
        <button aria-label="Fit graph" onClick={() => set(undefined)}>
          <Scan />
        </button>
        <button aria-label="Zoom in" onClick={() => adjust(1.25)}>
          <Plus />
        </button>
      </div>
    </div>
  );
}
