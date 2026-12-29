// Run against a fresh built web-ui-host fixture.
async page => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const button = name => page.getByRole("button", { name, exact: true });
  await button("A new home for Shepherd").click();
  await page.getByRole("status", { name: "Connected", exact: true }).waitFor();
  const composer = page.getByRole("textbox", { name: "Message Shepherd", exact: true });
  const draft = "Keep this draft when the optional panel fails";
  await composer.fill(draft);
  for (const [chunk, trigger] of [["ConversationSkills", "Conversation menu"], ["ConversationActions", "Conversation menu"], ["ConversationSettings", "Model and effort"]]) {
    const pattern = "**/" + chunk + "-*.js";
    let blocked = false;
    await page.route(pattern, route => { blocked = true; return route.abort(); });
    try {
      await button(trigger).click();
      if (chunk === "ConversationSkills") await page.getByRole("menuitem", { name: "Skills", exact: true }).click();
      if (chunk === "ConversationActions") await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("alert").filter({ hasText: "could not be displayed" }).waitFor();
      if (!blocked) throw Error("Did not intercept " + chunk);
      if (chunk === "ConversationSkills") await page.keyboard.press("Escape");
      else await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(label => document.activeElement?.getAttribute("aria-label") === label, trigger);
      if (await composer.inputValue() !== draft) throw Error("Lost draft after " + chunk + " failed");
    } finally { await page.unroute(pattern); }
  }
}
