// Run with playwright-cli run-code on a fresh tests/fixtures/web-ui-host.ts.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.keyboard.press("Control+k");
  const search = page.getByLabel("Search loaded conversations");
  await search.fill("missing thread");
  await page.getByText("No matches in loaded conversations.").waitFor();
  await search.fill("shePHerd");
  await button("A new home for Shepherd").waitFor();
  await page.keyboard.press("Escape");
  await button("User · Control Centre").click();
  await page.getByRole("dialog").getByRole("button", { name: "Display" }).click();
  await page.getByLabel("Larger text").check();
  await page.getByLabel("Larger text").uncheck();
  await page.keyboard.press("Escape");
  await button("Open swarms").click();
  await page.getByRole("dialog", { name: "Swarms" }).waitFor();
  await page.keyboard.press("Escape");
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    if (await page.locator(".home").evaluate(el => el.scrollWidth > el.clientWidth)) throw Error("Home overflow at " + width);
  }
  await page.getByLabel("Task project").fill("~/workspace");
  await page.getByLabel("New task", { exact: true }).fill("Keep this first message");
  await page.route("**/messages", route => route.abort());
  await button("Send new task").click();
  await page.getByRole("alert").filter({ hasText: "Your draft is kept" }).waitFor();
  const draft = page.getByLabel("Message Shepherd", { exact: true });
  if (await draft.inputValue() !== "Keep this first message") throw Error("First draft lost");
  await page.unroute("**/messages");
  await button("Open conversations").click();
  await button("Shepherd home").click();
  await page.getByLabel("New task", { exact: true }).fill("Another first message");
  await button("Send new task").click();
  await page.getByRole("article").getByText("Another first message", { exact: true }).waitFor();
  if (errors.length) throw Error(errors.join("\n"));
  return "Home, search, preferences, swarm entry, narrow layouts and first-message recovery passed";
}
