import { expect, test } from "bun:test";
import { conversationRows, matchesRow } from "../ui/src/catalog";
import { host, type Catalog } from "../ui/src/fleet";

test("search joins attached and stored conversations only on their own device", () => {
  const page: Catalog = {
    device: host, cursor: null,
    threads: [{ threadId: "same", provider: "codex", name: "Release", preview: "Inspect changelog",
      archived: false, cwd: "~/local", createdAt: 1, updatedAt: 2, canUnarchive: true }],
    handles: [{ id: "local", threadId: "same", activity: "review", project: "owner/repo" }],
  };
  const rows = conversationRows([page, {
    device: { id: "other", name: "Office laptop" }, cursor: null, threads: [],
    handles: [{ id: "remote", threadId: "same", project: "owner/another", name: "Other", provider: "claude" }],
  }], false);
  expect(rows.map(row => [row.title, row.activity])).toEqual([["Other", undefined], ["Release", "review"]]);
  expect(rows[0]!.key).not.toBe(rows[1]!.key);
  for (const term of [" Office ", "laptop", "CLAUDE", "another"]) {
    expect(rows.filter(row => matchesRow(row, term))).toEqual([rows[0]!]);
  }
  for (const term of ["CHANGELOG", "owner/repo", "local", "codex", "release"]) {
    expect(rows.filter(row => matchesRow(row, term))).toEqual([rows[1]!]);
  }
  expect(conversationRows([{ ...page, threads: [] }], true)).toEqual([]);
});

test("idle team records do not become chats ahead of paginated history", () => {
  const page: Catalog = {
    device: host, cursor: "older", handles: [],
    threads: [{ threadId: "current", provider: "codex", name: "Release", preview: "",
      archived: false, cwd: "~", createdAt: 2, updatedAt: 2, canUnarchive: true }],
    detached: [
      { threadId: "older", project: "~", name: "Team", workers: 4 },
      { threadId: "empty", project: "~", name: "Team", workers: 0 },
      { threadId: "current", project: "~", name: "Team", workers: 2 },
      { threadId: "pending", project: "~", name: "Check changes", workers: 1, activity: "review" },
    ],
  };
  const rows = conversationRows([page], false);
  expect(rows.map(r => [r.title, r.workers])).toEqual([["Check changes", 1], ["Release", 2]]);
  page.threads.push({ ...page.threads[0]!, threadId: "older", name: "Past review", updatedAt: 1 });
  expect(conversationRows([page], false).map(r => [r.title, r.workers])).toEqual([
    ["Check changes", 1], ["Release", 2], ["Past review", 4],
  ]);
});
