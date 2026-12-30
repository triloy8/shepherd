// Run with the isolated web-ui-host fixture.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 393, height: 719 });
  await button("Open conversations").click();
  await button("Paginated history").click();
  await page.getByText("History turn 33", { exact: true }).waitFor();
  await page.locator(".chat-scroll").evaluate(el => { el.scrollTop = 0; });
  await button("Go to latest message").waitFor();
  await button("Open conversations").click();
  const drawer = page.locator(".sidebar-open");
  await drawer.evaluate(async el => { await Promise.all(el.getAnimations().map(anim => anim.finished)); });
  await page.screenshot({path: "/tmp/sh-chat-drawer.png"});
  for (const width of [393, 320, 430]) {
    await page.setViewportSize({width, height: 719});
    const layout = await drawer.evaluate(el => {
      const backdrop = document.querySelector(".drawer-backdrop");
      const latest = document.querySelector(".latest-button").getBoundingClientRect();
      return {
        width: el.getBoundingClientRect().width,
        row: el.querySelector(".thread-button").getBoundingClientRect().height,
        filter: getComputedStyle(document.querySelector(".main-pane")).filter,
        covered: document.elementFromPoint(innerWidth - 8, latest.y + 10) === backdrop &&
          document.elementFromPoint(latest.x + 10, latest.y + 10).closest(".sidebar") === el,
        overflow: el.scrollWidth > el.clientWidth
      };
    });
    if (Math.abs(layout.width - Math.min(width * .87,315)) > .1 || layout.row !== 44 ||
        !layout.covered || layout.overflow || layout.filter !== "blur(5px)") throw Error(JSON.stringify(layout));
  }
  await page.mouse.click(410, 340);
  await drawer.waitFor({state:"detached"});
  if (await page.locator(".main-pane").evaluate(el => getComputedStyle(el).filter !== "none")) throw Error("Chat stayed blurred");
  await button("Go to latest message").click();
  return "Drawer sizing, blur, backdrop dismissal and chat scroll controls passed";
}
