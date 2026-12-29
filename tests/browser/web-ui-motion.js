// Run against tests/fixtures/web-ui-host.ts in Firefox.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const profile = button("User · Control Centre");
  const sheet = page.getByRole("dialog", { name: "Control Centre", exact: true });
  const drawer = page.locator(".sidebar");
  const check = async (target, name, duration) => {
    const actual = await target.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.animationName, style.animationDuration];
    });
    if (actual[0] !== name || (duration && actual[1] !== duration)) throw Error(JSON.stringify(actual));
  };
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1280, height: 900 });
  if (await page.locator(".sidebar-footer button").count() !== 1) throw Error("Duplicate shortcuts");
  await profile.click();
  await check(sheet, "enter-sheet", "0.14s");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Open conversations").click();
  await check(drawer, "enter-drawer", "0.18s");
  await page.screenshot({ path: "/tmp/shepherd-v1-sidebar.png", animations: "disabled" });
  await profile.click();
  await check(sheet, "enter-sheet", "0.18s");
  await page.screenshot({ path: "/tmp/shepherd-v1-centre.png", animations: "disabled" });
  await button("Display & alerts").click();
  const motion = page.getByRole("checkbox", { name: "Motion", exact: true });
  await motion.uncheck();
  await page.keyboard.press("Escape");
  await button("Open conversations").click();
  await check(drawer, "none");
  await profile.click();
  await check(sheet, "none");
  await button("Display & alerts").click();
  await motion.check();
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button("Open conversations").click();
  await check(drawer, "none");
  await profile.click();
  await check(sheet, "none");
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: null });
  return "Single profile row, drawer and sheet motion, app and system reduced motion passed";
}
