import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface SkillEntry {
  name: string;
  description: string;
  path: string;
}

export interface RuleEntry {
  name: string;
  body: string;
  path: string;
}

export interface SkillsCatalog {
  skills: SkillEntry[];
  rules: RuleEntry[];
}

export interface SkillsCatalogOptions {
  home: string;
  env?: NodeJS.ProcessEnv;
  skillsDir?: string;
  rulesDir?: string;
}

export function resolveSkillsDir(home: string, env?: NodeJS.ProcessEnv): string {
  const override = env?.SHEPHERD_SKILLS_DIR?.trim();
  return override || join(home, ".agents", "skills");
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!match) return { meta: {}, body: raw.trim() };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = unquote(line.slice(colon + 1));
    if (key) meta[key] = value;
  }
  return { meta, body: raw.slice(match[0].length).trim() };
}

function listDirectory(dir: string): string[] {
  try {
    if (!statSync(dir).isDirectory()) return [];
    return readdirSync(dir).filter(entry => !entry.startsWith(".")).sort();
  } catch {
    return [];
  }
}

export function loadSkillsCatalog(options: SkillsCatalogOptions): SkillsCatalog {
  const skillsDir = options.skillsDir ?? resolveSkillsDir(options.home, options.env);
  const skills: SkillEntry[] = [];
  for (const entry of listDirectory(skillsDir)) {
    const skillFile = join(skillsDir, entry, "SKILL.md");
    try {
      if (!statSync(skillFile).isFile()) continue;
      const { meta } = parseFrontmatter(readFileSync(skillFile, "utf8"));
      skills.push({
        name: meta.name || entry,
        description: meta.description || "",
        path: skillFile,
      });
    } catch {
      continue;
    }
  }

  const rules: RuleEntry[] = [];
  if (options.rulesDir) {
    for (const entry of listDirectory(options.rulesDir)) {
      if (!entry.endsWith(".md")) continue;
      const ruleFile = join(options.rulesDir, entry);
      try {
        if (!statSync(ruleFile).isFile()) continue;
        const { meta, body } = parseFrontmatter(readFileSync(ruleFile, "utf8"));
        if (meta.trigger !== "always_on" || !body) continue;
        rules.push({ name: entry.replace(/\.md$/, ""), body, path: ruleFile });
      } catch {
        continue;
      }
    }
  }

  return { skills, rules };
}

export function formatSkillsPrompt(catalog: SkillsCatalog): string {
  const sections: string[] = [];
  if (catalog.skills.length > 0) {
    const lines = catalog.skills.map(skill =>
      skill.description
        ? `- ${skill.name}: ${skill.description} (file: ${skill.path})`
        : `- ${skill.name} (file: ${skill.path})`,
    );
    sections.push(`Available skills (read a skill's SKILL.md before using it):\n${lines.join("\n")}`);
  }
  for (const rule of catalog.rules) {
    sections.push(rule.body);
  }
  return sections.join("\n\n");
}
