// Run only against tests/fixtures/web-ui-host.ts, starting with a fresh tab.
async (page) => {
  const origin = new URL(page.url()).origin;
  const before = await page.evaluate(() => fetch('/api/host').then(r => r.json()));
  if (before.runningCommit !== 'fixture-initial') throw Error('Expected the isolated restart fixture');
  await page.getByRole('button', { name: 'A new home for Shepherd', exact: true }).click();
  const connected = page.getByRole('status', { name: 'Connected', exact: true });
  await connected.waitFor();
  await page.getByText('Where did we leave off?', { exact: true }).waitFor();
  const composer = page.getByRole('textbox', { name: 'Message Shepherd' });
  await composer.fill('Draft across an external restart');
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
  });
  const other = await page.context().newPage();
  try {
    await other.setViewportSize({ width: 390, height: 844 });
    const result = await page.evaluate(async () => {
      const response = await fetch('/api/host/actions', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'restart', requestId: crypto.randomUUID() }) });
      return response.status;
    });
    if (result !== 202) throw Error('Fixture restart was refused');
    await other.goto(origin);
    await other.getByRole('heading', { name: 'Reconnecting to Shepherd…' }).waitFor({ timeout: 2500 });
    if (await other.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Recovery page overflow');
    await other.locator('#root').waitFor({ timeout: 15000 });
    await page.waitForFunction(old => fetch('/api/host').then(r => r.ok && r.json()).then(h => h && h.instanceId !== old).catch(() => false),
      before.instanceId, { polling: 300, timeout: 15000 });
    await connected.waitFor({ timeout: 20000 });
    if (await composer.inputValue() !== 'Draft across an external restart') throw Error('Draft lost');
    if (posts.join() !== '/api/host/actions,/api/conversations') throw Error('Unexpected writes ' + posts);
    return 'External restart, mobile recovery page, automatic resume and draft preservation passed';
  } finally { await other.close(); }
}
