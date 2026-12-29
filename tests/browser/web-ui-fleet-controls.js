// Run with the built UI. Every API response, including host mutations, is simulated in this tab.
async (page) => {
  const writes = [];
  let workerInstance = "first";
  let disconnected = false;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const remote = path.startsWith("/api/fleet/laptop/");
    const json = body => route.fulfill({ json: body });
    if (req.method() !== "GET") {
      writes.push([path, req.postDataJSON().action, req.postDataJSON().branch]);
      disconnected = true;
      return route.fulfill({ status: 202, json: { id: req.postDataJSON().requestId, phase: "restarting", action: "restart", message: "Restarting" } });
    }
    if (path === "/api/fleet") return json({ hostName: "shepherd-host", devices: disconnected ? [] : [{ id: "laptop", name: "shepherd-laptop" }] });
    if (remote && disconnected) return route.fulfill({ status: 503, json: {} });
    if (path.endsWith("/host")) return json({ available: true, instanceId: remote ? workerInstance : "hub", startedAt: "today",
      runningCommit: remote ? "worker-build" : "hub-build", checkout: null, operation: null });
    return json({ conversations: [], threads: [], nextCursor: null, providers: [], battery: null });
  });
  await page.reload();
  await page.getByLabel("Open conversations", { exact: true }).click();
  await page.getByRole('button', { name: 'User · Control Centre', exact: true }).click();
  await page.getByRole("button", { name: "Host controls", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Host controls" });
  const picker = dialog.getByLabel("Host device");
  const button = name => dialog.getByRole("button", { name, exact: true });
  await dialog.getByText("hub-build").waitFor();
  await button("Restart host").click();
  await picker.selectOption("laptop");
  await dialog.getByText("worker-build").waitFor();
  if (await button("Confirm restart").count()) throw Error("Confirmation survived a device change");
  await button("Restart host").click();
  await dialog.locator("strong", { hasText: "shepherd-laptop" }).waitFor();
  await button("Confirm restart").click();
  await dialog.getByText(/Waiting for Shepherd to reconnect/).waitFor();
  await dialog.locator("option:disabled").waitFor({ state: "attached" });
  if (await picker.inputValue() !== "laptop") throw Error("Disconnected selection fell back to the hub");
  workerInstance = "second";
  disconnected = false;
  await dialog.getByText(/Host reconnected/).waitFor();
  await dialog.getByLabel("Deployment branch", { exact: true }).fill("feature/fleet");
  await button("Deploy host").click();
  await button("Confirm deploy").click();
  await dialog.getByText(/Waiting for Shepherd to reconnect/).waitFor();
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error("Mobile overflow");
  const expected = [["/api/fleet/laptop/host/actions", "restart", null], ["/api/fleet/laptop/host/actions", "deploy", "feature/fleet"]];
  if (JSON.stringify(writes) !== JSON.stringify(expected)) throw Error("Misdirected or repeated action: " + JSON.stringify(writes));
  return writes;
}
