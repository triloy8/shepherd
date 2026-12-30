// Run against a fresh isolated fixture.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const row = (threadId, name, archived = false) => ({ threadId, name, archived, provider: "codex", cwd: "~/workspace",
    preview: name, createdAt: 1, updatedAt: 2, canUnarchive: true });
  const writes = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const url = new URL(req.url());
    const json = body => route.fulfill({ json: body });
    if (req.method() !== "GET") { writes.push(url.pathname); return json({ ok: true }); }
    if (url.pathname === "/api/threads") {
      if (url.searchParams.get("archived") === "true") return json({ threads: [row("saved", "Prior work", true)],
        previews: [{ threadId: "saved", id: "archive-preview" }], nextCursor: null });
      if (url.searchParams.get("cursor")) return json({ threads: [row("older", "Needle in older work")], nextCursor: null });
      return json({ threads: Array.from({ length: 60 }, (_, i) => row(String(i), "Task " + i)), nextCursor: "another" });
    }
    if (url.pathname === "/api/conversations") return json({ conversations: [
      { id: "a", threadId: "1", project: "~", activity: "background", workers: 2 },
      { id: "b", threadId: "2", project: "~", activity: "review", workers: 1, approvals: 1,
        decisions: [{ threadId: "child", manager: "2", name: "Reviewer" }] },
      { id: "c", threadId: "3", project: "~", activity: "failed" }
    ], detached: [
      { threadId: "older", name: "Team", project: "~", workers: 4 },
      { threadId: "outside", name: "Team", project: "~", workers: 0 }
    ] });
    if (url.pathname === "/api/conversations/archive-preview/turns") return json({ data: [{ id: "one", status: "completed",
      items: [{ id: "test", type: "assistant_message", text: "Read without resuming" }] }], nextCursor: null });
    return route.continue();
  });
  try {
    await page.reload();
    await page.locator("nav").getByText("Task 1", { exact: true }).waitFor();
    if (await page.locator("nav").getByText("Team", { exact: true }).count()) throw Error("Idle rosters appeared as conversations");
    await page.locator("nav").evaluate(el => { el.scrollTop = 317; });
    await page.waitForFunction(() => document.querySelector("nav").scrollTop === 317);
    await button("Active").click();
    if (await page.locator("nav .thread-button").count() !== 2) throw Error("Wrong active count");
    await button("All").click();
    if (await page.locator("nav").evaluate(el => el.scrollTop) !== 317) throw Error("List position lost");
    await button("Notifications").click();
    await page.getByText("Reviewer needs a decision").waitFor();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").locator("input").fill("needle");
    await page.getByRole("dialog").getByText("Needle in older work").waitFor();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 393, height: 800 });
    await button("View all").last().click();
    const tabs = page.getByRole("group", { name: "Activity filter" });
    if (await tabs.getByRole("button").count() !== 9) throw Error("Missing status filter");
    await tabs.getByText("Background").click();
    await page.getByText("2 workers", { exact: true }).waitFor();
    await tabs.getByText("Archived").click();
    await page.locator(".history-page").getByText("Prior work", { exact: true }).click();
    await page.getByText("Read without resuming").waitFor();
    if (writes.length) throw Error("Archive preview issued a write");
    await button("Restore conversation").click();
    await tabs.waitFor();
    if (writes.join() !== "/api/threads/saved/unarchive") throw Error(writes.join());
    await button("New").click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "New task");
    if (errors.length) throw Error(errors.join());
    return "Filters, position restoration, worker alerts, deep search, read-only archive and Home focus passed";
  } finally { await page.unrouteAll({ behavior: "wait" }); }
}
