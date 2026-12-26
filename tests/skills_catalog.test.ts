import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSkillsPrompt, loadSkillsCatalog, parseFrontmatter } from "../server/providers/shared/skills_catalog.js";

test("parseFrontmatter parses YAML metadata and strips quotes", () => {
  const parsed = parseFrontmatter('---\nname: "message-board"\ndescription: \'Shared board\'\ntrigger: always_on\n---\n\nBody text\n');
  expect(parsed).toEqual({
    meta: { name: "message-board", description: "Shared board", trigger: "always_on" },
    body: "Body text",
  });
  expect(parseFrontmatter("Plain body")).toEqual({ meta: {}, body: "Plain body" });
});

test("loadSkillsCatalog discovers skills, skips hidden entries, filters always_on rules, and supports SHEPHERD_SKILLS_DIR", () => {
  const root = mkdtempSync(join(tmpdir(), "shepherd-skills-catalog-"));
  try {
    const home = join(root, "home");
    const defaultSkills = join(home, ".agents", "skills");
    const rulesDir = join(home, ".gemini", "config", "rules");
    mkdirSync(join(defaultSkills, "github"), { recursive: true });
    mkdirSync(join(defaultSkills, ".hidden"), { recursive: true });
    mkdirSync(join(defaultSkills, "no-skill-md"), { recursive: true });
    mkdirSync(rulesDir, { recursive: true });

    writeFileSync(join(defaultSkills, "github", "SKILL.md"), "---\nname: github\ndescription: GitHub workflow\n---\n# GitHub\n");
    writeFileSync(join(defaultSkills, ".hidden", "SKILL.md"), "---\nname: hidden\ndescription: Ignored\n---\n");
    writeFileSync(join(rulesDir, "always.md"), "---\ntrigger: always_on\n---\n# Always rule\nKeep commits clean.\n");
    writeFileSync(join(rulesDir, "manual.md"), "---\ntrigger: manual\n---\n# Manual rule\nIgnored.\n");

    const catalog = loadSkillsCatalog({ home, rulesDir });
    expect(catalog.skills).toEqual([
      { name: "github", description: "GitHub workflow", path: join(defaultSkills, "github", "SKILL.md") },
    ]);
    expect(catalog.rules).toEqual([
      { name: "always", body: "# Always rule\nKeep commits clean.", path: join(rulesDir, "always.md") },
    ]);

    const prompt = formatSkillsPrompt(catalog);
    expect(prompt).toContain("Available skills (read a skill's SKILL.md before using it):");
    expect(prompt).toContain(`- github: GitHub workflow (file: ${join(defaultSkills, "github", "SKILL.md")})`);
    expect(prompt).toContain("# Always rule\nKeep commits clean.");
    expect(prompt).not.toContain("Manual rule");

    // SHEPHERD_SKILLS_DIR override and symlinked directory support.
    const altTarget = join(root, "alt-skills");
    const altLink = join(root, "alt-link");
    mkdirSync(join(altTarget, "message-board"), { recursive: true });
    writeFileSync(join(altTarget, "message-board", "SKILL.md"), "---\nname: message-board\ndescription: Board API\n---\n");
    symlinkSync(altTarget, altLink);

    const overridden = loadSkillsCatalog({ home, env: { SHEPHERD_SKILLS_DIR: altLink } });
    expect(overridden.skills).toEqual([
      { name: "message-board", description: "Board API", path: join(altLink, "message-board", "SKILL.md") },
    ]);
    expect(overridden.rules).toEqual([]);

    // Missing directories return empty catalog and empty prompt.
    const empty = loadSkillsCatalog({ home: join(root, "missing"), rulesDir: join(root, "missing-rules") });
    expect(empty).toEqual({ skills: [], rules: [] });
    expect(formatSkillsPrompt(empty)).toBe("");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
