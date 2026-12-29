// Simulated hub and worker. Usage should follow the picker without changing the open chat.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const writes = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const remote = path.startsWith("/api/fleet/phone/");
    const json = body => route.fulfill({ json: body });
    if (req.method() !== "GET") { writes.push(path); return route.abort(); }
    if (path === "/api/fleet") return json({ devices: [{ id: "phone", name: "Phone" }] });
    if (path.endsWith("/providers")) return json({ providers: [
      { id: "fixture", displayName: "Agent", isDefault: true, capabilities: { accountReset: true } }
    ] });
    if (path.endsWith("/limits")) return json({ provider: "fixture", windows: [],
      account: { plan: remote ? "Phone plan" : "Hub plan" }, resets: { availableCount: 1 } });
    return json({ threads: [], nextCursor: null, conversations: [], battery: null });
  });
  try {
    await page.reload();
    await button("User · Control Centre").click();
    await button("Usage & limits").click();
    await page.getByText("Hub plan", { exact: true }).waitFor();
    await button("Use available reset").waitFor();
    const device = page.getByRole("combobox", { name: "Usage device" });
    await device.selectOption("phone");
    await page.getByText("Phone plan", { exact: true }).waitFor();
    if (await button("Use available reset").count()) throw Error("Worker offered a hub reset");
    await device.selectOption({ label: "This host" });
    await page.getByText("Hub plan", { exact: true }).waitFor();
    if (writes.length || new URL(page.url()).searchParams.has("device")) throw Error("Usage switched chats or submitted an action");
  } finally { await page.unrouteAll({ behavior: "wait" }); }
  return "Remote usage stays read-only and switching devices restores hub controls";
}
