// Run against the built UI with simulated API responses only.
async page => {
  await page.setViewportSize({ width: 1280, height: 800 });
  let fail = false, removed = false;
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/fleet") return route.fulfill({ json: { devices: removed ? [] : [{ id: "node", name: "Laptop" }] } });
    if (url.pathname === "/api/fleet/node/threads") {
      if (fail) return route.fulfill({ status: 503, json: { error: { message: "Laptop unavailable" } } });
      const archived = url.searchParams.get("archived") === "true";
      return route.fulfill({ json: {
        threads: [{ threadId: "remote", name: archived ? "Remote archived" : "Remote active", preview: "", archived }],
        nextCursor: null,
      } });
    }
    return route.fulfill({ json: { conversations: [], threads: [], nextCursor: null, providers: [], battery: null } });
  });
  try {
    await page.reload();
    const button = name => page.getByRole("button", { name, exact: true });
    const row = page.locator("nav").getByText("Remote active", { exact: false });
    await row.waitFor();
    fail = true;
    await button("Refresh conversations").click();
    await page.getByText(/Laptop unavailable.*Showing previous results/).waitFor();
    if (!await row.isVisible()) throw Error("Failed refresh lost the catalog");
    await button("Archived").click();
    await page.getByText("Laptop · Laptop unavailable", { exact: true }).waitFor();
    if (await row.count()) throw Error("Active rows leaked into archived view");
    fail = false;
    await button("Active").click();
    await page.getByText("No active conversations.").waitFor();
    await button("All").click();
    await row.waitFor();
    removed = true;
    fail = true;
    await row.waitFor({ state: "hidden", timeout: 10000 });
  } finally { await page.unroute("**/api/**"); }
}
