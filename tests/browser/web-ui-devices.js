// Run against the isolated web-ui-host fixture.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const battery = page.getByRole("img", { name: /Host battery: 41%, charging/ });
  let reads = 0;
  await page.route("**/api/fleet", route => route.fulfill({ json: {
    hostName: "shepherd-host", devices: [{ id: "laptop", name: "shepherd-laptop" }]
  } }));
  await page.route("**/api/fleet/laptop/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/host/battery")) reads++;
    return route.fulfill({ json: { providers: [], threads: [], nextCursor: null, conversations: [] } });
  });
  await page.route("**/api/host/battery", route => {
    reads++;
    return route.fulfill({ json: { battery: { percentage: 41, status: "charging" } } });
  });
  await page.route("**/api/host?metrics=1", route => route.fulfill({ json: {
    runningCommit: "123456789", metrics: { os: "Linux", cpu: 7, ram: 48 },
    checkout: { matchingRemoteRefs: ["origin/main"] }
  } }));
  await page.setViewportSize({ width: 393, height: 760 });
  await page.reload();
  await button("Open conversations").click();
  await button("User · Control Centre").click();
  await button("Devices").click();
  await page.getByText("Connected devices · 2").waitFor();
  if (reads || await battery.count()) throw Error("Battery loaded outside device details");
  const row = name => page.locator(".device-row").filter({ hasText: name });
  await row("shepherd-host").click();
  await battery.waitFor();
  await page.getByText("CPU 7%").waitFor();
  await page.getByText("RAM 48%").waitFor();
  await page.screenshot({path: "/tmp/sh-devices.png"});
  for (const width of [320, 393, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    if (await page.locator(".centre-sheet[open]").evaluate(el => el.scrollWidth > el.clientWidth)) throw Error("Device overflow at " + width);
  }
  await row("shepherd-laptop").click();
  if (await battery.count() || reads !== 1) throw Error("Battery shown on a worker");
  await button("Start on shepherd-laptop").click();
  await button("Choose device").click();
  const picker = page.getByRole("dialog").getByRole("button", { pressed: true });
  if (!(await picker.innerText()).includes("shepherd-laptop")) throw Error("Wrong start destination");
  return "Device layout, readings, battery isolation and start destination passed";
}
