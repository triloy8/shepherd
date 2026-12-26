// Run against tests/fixtures/web-ui-host.ts using playwright-cli run-code.
async page => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:8799');
  await page.getByRole('button', { name: 'Paginated history', exact: true }).click();
  await page.getByText('History turn 33', { exact: true }).waitFor();
  const input = page.getByRole('textbox', { name: 'Message Shepherd', exact: true });
  const scroll = page.locator('.chat-scroll');
  const settled = following => page.waitForFunction(following => {
    const chat = document.querySelector('.chat-scroll');
    const composer = document.querySelector('.composer-area');
    const space = parseFloat(getComputedStyle(document.querySelector('.chat-content')).paddingBottom);
    return chat.scrollHeight > chat.clientHeight + 120 && space === Math.ceil(composer.getBoundingClientRect().height) + 20 &&
      (following ? chat.scrollHeight - chat.scrollTop - chat.clientHeight < 2 : chat.scrollTop === 0);
  }, following);
  await settled(true);
  await input.fill('a');
  const writes = await input.evaluate(async el => {
    let count = 0;
    const observer = new MutationObserver(records => { count += records.length; });
    observer.observe(el, { attributes: true, attributeFilter: ['style'] });
    el.setRangeText('b', 1, 1, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => requestAnimationFrame(resolve));
    observer.disconnect();
    return count;
  });
  if (writes || await input.inputValue() !== 'ab') throw Error('Compact typing changed inline sizing or lost text');
  await input.fill('long line\n'.repeat(20));
  await settled(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(true);
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await page.getByRole('button', { name: 'Go to latest message' }).waitFor();
  await input.fill('short');
  await settled(false);
  await input.fill('long line\n'.repeat(20));
  await settled(false);
  return 'Compact typing avoids style writes. Composer growth and shrinkage respect follow and history reading.';
}
