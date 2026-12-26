// Run against an isolated tests/fixtures/web-ui-host.ts with an empty selection.
async page => {
  const reads = { settings: 0, context: 0, turns: 0 };
  let conflict = true;
  page.on('request', request => {
    const endpoint = new URL(request.url()).pathname.split('/').pop();
    if (endpoint === 'settings' || endpoint === 'context') reads[endpoint]++;
  });
  await page.route('**/api/conversations/*/turns?*', route => {
    reads.turns++;
    if (!conflict) return route.continue();
    return route.fulfill({ status: 409, json: { error: { code: 'history_changed', message: 'Fixture history conflict' } } });
  });
  await page.getByRole('button', { name: 'A new home for Shepherd', exact: true }).click();
  const notice = page.getByText('Fixture history conflict', { exact: true });
  await notice.waitFor();
  // Allow the initial request plus three retries and detect a runaway loop.
  await page.waitForTimeout(2400);
  if (reads.turns !== 4 || reads.settings !== 1 || reads.context !== 1) throw Error(JSON.stringify(reads));
  conflict = false;
  const check = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await check();
  await notice.waitFor({ state: 'hidden' });
  await page.route('**/api/conversations/*/messages', route => route.fulfill({
    status: 400, json: { error: { code: 'invalid_message', message: 'Fixture send failure' } },
  }));
  const composer = page.getByRole('textbox', { name: 'Message Shepherd' });
  await composer.fill('Keep this draft');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const failure = page.getByText(/Fixture send failure.*Your draft is kept/);
  await failure.waitFor();
  const recovered = page.waitForResponse(response => response.url().includes('/turns?'));
  await check();
  await recovered;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (!await failure.isVisible() || await composer.inputValue() !== 'Keep this draft') throw Error('Sync lost the action error or draft');
}
