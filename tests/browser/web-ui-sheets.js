// Run against an isolated fixture. Verify the browser's actual cancellation route.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 393, height: 800 });
  const drag = async (dialog, dy) => dialog.evaluate((el, dy) => {
    const start = el.getBoundingClientRect().top + 14;
    const touch = (type, clientY) => {
      const t = { identifier: 5, clientX: 185, clientY };
      el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), {
        touches: type === "touchstart" ? [t] : [], changedTouches: [t],
      }));
    };
    touch("touchstart", start);
    touch("touchend", start + dy);
  }, dy);
  await button("Notifications").click();
  const sheet = page.getByRole("dialog", { name: "Notifications" });
  await sheet.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
  if (!await page.locator(".app-shell").evaluate(el => getComputedStyle(el).filter === "blur(5px)")) throw Error("Missing background blur");
  await drag(sheet, 30);
  if (!await sheet.isVisible()) throw Error("Short drag dismissed sheet");
  await drag(sheet, 85);
  await sheet.waitFor({ state: "hidden" });
  await button("Open conversations").click();
  await button("Paginated history").click();
  await button("Conversation menu").click();
  const options = page.getByRole("dialog", { name: "Options" });
  await options.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
  await page.screenshot({path: "/tmp/v1-options.png"});
  await drag(options, 85);
  await options.waitFor({state:"hidden"});
  await button("Conversation details").click();
  const details = page.getByRole("dialog", { name: "Conversation details" });
  await details.getByText("Host", {exact: true}).waitFor();
  await drag(details, 80);
  await details.waitFor({state:"hidden"});
  if (await page.locator(".app-shell").evaluate(el => getComputedStyle(el).filter !== "none")) throw Error("Blur survived dismissal");
  return "Navigation and conversation sheets dismiss from grip, preserve short drags and release blur";
}
