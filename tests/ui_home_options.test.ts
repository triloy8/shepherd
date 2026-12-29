import { expect, test } from "bun:test";
import { homeSections, projectChoices, skillMention, validProject } from "../ui/src/home-options";
import { taskDefaults } from "../ui/src/preferences";

test("Home shows every active task by priority and four idle or offline conversations", () => {
  const rows = ["running", "", "background", "offline", "review", "waiting", "failed", "review", "", "", ""]
    .map((activity, index) => ({ activity, index }));
  const { active, recent } = homeSections(rows);
  expect(active.map(r => r.index)).toEqual([4, 7, 5, 6, 0, 2]);
  expect(recent.map(r => r.index)).toEqual([1, 3, 8, 9]);
  expect(homeSections([])).toEqual({ active: [], recent: [] });
});

test("Task model and effort are scoped to the chosen device and provider and do not mutate saved defaults", () => {
  const saved = { device: "a", agent: "bot", project: "~", model: "Large", effort: "Focused" };
  const override = { ...saved, model: "Other", effort: "" };
  expect(taskDefaults(saved, "a", "bot", " ~/work ", override)).toEqual({ ...override, project: "~/work" });
  expect(taskDefaults(saved, "a", "bot", "~")).toEqual(saved);
  expect(taskDefaults(saved, "", "bot", "~", override).model).toBe("");
  expect(taskDefaults(saved, "a", "other", "~", override).effort).toBe("");
  expect(saved.model).toBe("Large");
});

test("Project suggestions exclude other machines and absolute paths", () => {
  const rows = ["~/path with spaces", "foo/bar", "foo/bar", "/private", "~/other"].map((project, i) => ({
    key: String(i), title: "Test", device: { id: i === 4 ? "remote" : "", name: "Host" },
    handle: { id: String(i), project, threadId: String(i) },
  }));
  expect(projectChoices(rows, "", "~", "foo/bar")).toEqual(["~", "foo/bar", "~/path with spaces"]);
  expect(validProject("/private")).toBe(false);
  expect(validProject("foo/bar/baz")).toBe(false);
});

test("Skill requests are visible in the prompt and duplicate mentions are avoided", () => {
  expect(skillMention("Check this", "review")).toBe("$review Check this");
  expect(skillMention("$review Check this", "$review")).toBe("$review Check this");
});
