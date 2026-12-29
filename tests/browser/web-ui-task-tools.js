// Run with playwright-cli against a fresh web-ui-host fixture.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const writes = [];
  page.on("request", request => {
    if (request.method() === "POST") writes.push(new URL(request.url()).pathname.split("/").pop());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Choose device").click();
  await page.getByRole("dialog").getByRole("button", { pressed: true }).click();
  await button("Choose agent").click();
  await button("Codex").click();
  await button("Model and effort").click();
  await page.getByRole("combobox", { name: "Model", exact: true }).selectOption("large");
  await page.getByRole("combobox", { name: "Reasoning effort", exact: true }).selectOption("high");
  await button("Skills").click();
  const skills = page.getByRole("dialog", { name: "Skills" });
  await skills.getByRole("textbox").fill("draft-test");
  await button("Request $draft-test").click();
  await button("Done").click();
  const input = page.getByLabel("New task", { exact: true });
  if (await input.inputValue() !== "$draft-test ") throw Error("Skill request missing");
  await input.fill("**Ready**");
  await button("More tools").click();
  if (!await button("Attach images").isEnabled()) throw Error("Image attachment unavailable");
  await page.locator(".home input[type=file]").setInputFiles("/tmp/shepherd-image-input-fixtures/only.png");
  await button("View only.png").waitFor();
  await button("More tools").click();
  await button("Preview").click();
  const preview = page.getByRole("dialog", { name: "Draft preview" });
  await preview.getByRole("img", { name: "only.png" }).waitFor();
  await preview.locator("strong").filter({ hasText: "Ready" }).waitFor();
  await button("Back to editing").click();
  if (writes.length) throw Error("Unexpected writes while composing: " + writes);
  await button("Send new task").click();
  await page.getByLabel("Message Shepherd", { exact: true }).waitFor();
  if (writes.join() !== "conversations,model,effort,messages") throw Error("Wrong setup order: " + writes);
  await button("More tools").click();
  await page.getByRole("group", { name: "Draft tools" }).getByRole("button", { name: "Skills" }).click();
  await skills.getByRole("button", { name: "Reload skills" }).waitFor();
  await page.keyboard.press("Escape");
  await button("Conversation context").click();
  await page.getByRole("dialog").getByRole("button", { name: "Usage & limits" }).click();
  await page.getByRole("dialog", { name: "Usage & limits" }).waitFor();
}
