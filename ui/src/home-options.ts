import type { ConversationRow } from "./catalog";

const priority = ["review", "waiting", "failed", "running", "background"];
export function homeSections<T extends { activity?: string }>(rows: T[]) {
  const rank = (row: T) => priority.indexOf(row.activity ?? "");
  return {
    active: rows.filter(row => rank(row) >= 0).sort((a, b) => rank(a) - rank(b)),
    recent: rows.filter(row => rank(row) < 0).slice(0, 4),
  };
}

export function validProject(value: string) {
  const project = value.trim();
  return project.length <= 4096 && (project === "~" || project.startsWith("~/") || /^[\w.-]+\/[\w.-]+$/.test(project));
}

export function projectChoices(rows: ConversationRow[], device: string, current: string, preferred?: string) {
  const options = new Set(["~"]);
  for (const project of [current, preferred]) if (project && validProject(project)) options.add(project.trim());
  for (const row of rows) {
    if (row.device.id !== device) continue;
    const project = row.handle?.project ?? row.thread?.cwd;
    if (project && validProject(project)) options.add(project.trim());
    if (options.size >= 10) break;
  }
  return [...options];
}

export function skillMention(text: string, name: string) {
  const token = "$" + name.replace(/^\$/, "");
  return text.split(/\s+/).includes(token) ? text : token + " " + text;
}
