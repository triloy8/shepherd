// Use only with a fresh web-ui-host test fixture.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await button("Start a conversation").click();
  await page.getByRole("textbox", { name: "Project", exact: true }).fill("owner/repo");
  await button("Create conversation").click();
  await page.getByRole("status", { name: "Connected" }).waitFor();
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem("shepherd.selection")).threadId);
  await button("Open swarms").click();
  await button("New team").click();
  await page.getByRole("combobox", { name: "Manager conversation" }).selectOption(id);
  await page.getByLabel("Team name").fill("Integration");
  await button("Create team").click();
  await button("Zoom in").click();
  await button("Fit graph").click();
  await button("List").click();
  const tree = page.locator(".tree");
  await tree.getByRole("button", { name: /Integration/ }).click();
  await button("Add worker").click();
  await page.getByLabel("Worker name").fill("Reviewer");
  await page.getByRole("combobox", { name: "Worker agent" }).selectOption("codex");
  await page.getByLabel("Assignment").fill("Check the fixture");
  await button("Delegate").click();
  await page.getByText("Request sent to the manager.", { exact: false }).waitFor();
  await button("Close Integration").click();
  await tree.getByRole("button", { name: /Reviewer/ }).click();
  await button("Retire worker").click();
  await button("Confirm retirement").click();
  await button("Show retired").click();
  await tree.getByRole("button", { name: /Reviewer/ }).waitFor();
  if (errors.length) throw Error(errors.join());
  return "Created a team, switched views, added a worker, requested dispatch and verified retirement";
}
