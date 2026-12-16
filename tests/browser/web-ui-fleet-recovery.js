// Run against the built UI with simulated API responses only.
async (page) => {
  let unavailable = false;
  let catalogReads = 0;
  let writes = 0;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== "GET") writes++;
    if (unavailable) return route.fulfill({ status: 503, json: {
      error: { code: "fleet_unavailable", message: "Fleet discovery is temporarily unavailable." },
    } });
    if (path === "/api/fleet") return route.fulfill({ json: { hostName: "shepherd-host", devices: [] } });
    if (path === "/api/threads") catalogReads++;
    return route.fulfill({ json: { conversations: [], threads: [], nextCursor: null, providers: [], battery: null } });
  });
  await page.reload();
  await page.getByText("Start a conversation", { exact: true }).waitFor();
  unavailable = true;
  const notice = page.getByText(/Fleet discovery is temporarily unavailable.*Retrying/);
  await notice.waitFor({ timeout: 12000 });
  const before = catalogReads;
  unavailable = false;
  await notice.waitFor({ state: "hidden", timeout: 12000 });
  for (let i = 0; i < 20 && catalogReads === before; i++) await page.waitForTimeout(100);
  if (!before || catalogReads === before || writes) throw Error(JSON.stringify({ before, catalogReads, writes }));
  return { before, catalogReads, writes };
}
