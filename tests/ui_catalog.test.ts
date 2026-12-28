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
