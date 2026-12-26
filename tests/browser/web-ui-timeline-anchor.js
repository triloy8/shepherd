// Run against a fresh tests/fixtures/web-ui-host.ts using playwright-cli run-code.
async page => {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('http://127.0.0.1:8799');
  await page.getByRole('button', { name: 'Paginated history', exact: true }).click();
  await page.getByRole('status', { name: 'Connected', exact: true }).waitFor();
  await page.getByText('History turn 29', { exact: true }).waitFor();
  const scroll = page.locator('.chat-scroll');
  const composer = page.getByRole('textbox', { name: 'Message Shepherd', exact: true });
  const latest = page.getByRole('button', { name: 'Go to latest message', exact: true });
  await settle();
  for (const [width, height] of [[390, 844], [844, 390], [1280, 900]]) {
    await page.setViewportSize({ width, height });
    await settle();
    const gap = await scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    if (gap >= 2 || await latest.count()) throw Error(`Lost bottom follow at ${width} × ${height} (${gap}px)`);
  }
  await composer.fill('Draft');
  await scroll.evaluate(el => { el.scrollTop = Math.round(el.scrollHeight / 2); });
  await latest.waitFor();
  await settle();
  await scroll.evaluate(el => {
    const list = el.querySelector('.message-user').parentElement;
    const query = list.querySelectorAll;
    list.dataset.anchorScans = '0';
    list.querySelectorAll = function(selector) {
      if (selector === '.timeline-entry') this.dataset.anchorScans = String(Number(this.dataset.anchorScans) + 1);
      return query.call(this, selector);
    };
  });
  await composer.pressSequentially(' edits');
  await settle();
  const scans = await scroll.evaluate(el => {
    const list = el.querySelector('[data-anchor-scans]');
    delete list.querySelectorAll;
    return Number(list.dataset.anchorScans);
  });
  if (scans) throw Error(`Typing caused ${scans} timeline scans`);
  const before = await scroll.evaluate(el => {
    const top = el.scrollTop;
    const first = el.querySelector('.message-user');
    first.style.paddingTop = `${parseFloat(getComputedStyle(first).paddingTop) + 200}px`;
    return top;
  });
  await settle();
  const moved = await scroll.evaluate(el => el.scrollTop) - before;
  if (Math.abs(moved - 200) > 1) throw Error(`Reader moved after growth above viewport (${moved}px correction)`);
  await latest.click();
  await latest.waitFor({ state: 'hidden' });
  return 'Bottom follow, draft edits and reader anchoring passed';
}
