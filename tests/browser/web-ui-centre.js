// Run against a fresh tests/fixtures/web-ui-host.ts.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const centre = async name => {
    if (!await button("User · Control Centre").count()) await button("Open conversations").click();
    await button("User · Control Centre").click();
    await page.getByRole("dialog").getByRole("button", { name, exact: true }).click();
  };
  const writes = [];
  page.on("request", req => {
    if (req.method() === "POST") writes.push(new URL(req.url()).pathname.split("/").pop());
  });
  await centre("Devices");
  await page.getByRole("dialog").getByRole("button", { name: /This host/ }).click();
  await page.getByRole("dialog").getByText("Workspaces").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Usage & limits" }).click();
  await button("Back to Devices").click();
  await page.keyboard.press("Escape");
  await centre("New conversations");
  await page.getByRole("combobox", { name: "Default agent", exact: true }).selectOption("codex");
  await page.getByRole("combobox", { name: "Default model", exact: true }).selectOption("large");
  await page.getByRole("combobox", { name: "Default reasoning effort", exact: true }).selectOption("high");
  await label("Default project").fill("~/workspace");
  await page.keyboard.press("Escape"); // Changes persist without an explicit save.
  await page.reload();
  if (await button("Project").innerText() !== "~/workspace") throw Error("Default project lost");
  await button("Notifications").click();
  await button("Close notifications").click();
  await page.setViewportSize({ width: 360, height: 800 });
  await centre("Display & alerts");
  await label("Activity notifications").uncheck();
  await page.keyboard.press("Escape");
  await label("New task").fill("Test defaults");
  await button("Send new task").click();
  await page.getByRole("article").getByText("Test defaults", { exact: true }).waitFor();
  if (writes.join() !== "conversations,model,effort,messages") throw Error(writes.join());
  await button("Open conversations").click();
  await button("Shepherd home").click();
  await page.route("**/model", route => route.abort());
  await label("New task").fill("Do not send");
  await button("Send new task").click();
  await page.getByRole("alert").filter({ hasText: "No message was sent" }).waitFor();
  if (writes.filter(path => path === "messages").length !== 1) throw Error("Sent after failed settings");
  if (await label("Message Shepherd").inputValue() !== "Do not send") throw Error("Draft lost");
  await centre("Diagnostics");
  await button("Reset preferences").click();
  if (await label("Message Shepherd").inputValue() !== "Do not send") throw Error("Reset discarded draft");
  return "Device navigation, defaults, notifications, first-send ordering, failure and reset passed";
}
