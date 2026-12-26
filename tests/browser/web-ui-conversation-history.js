// Run against a fresh tests/fixtures/web-ui-host.ts with playwright-cli run-code.
async page => {
  await page.setViewportSize({ width: 390, height: 844 });
  const latest = { threadId: 'stored', name: 'Latest chat', provider: 'codex' };
  const older = { threadId: 'paged', name: 'Paginated history', provider: 'antigravity' };
  const pages = {
    start: { threads: [], nextCursor: 'visible' },
    visible: { threads: [latest], nextCursor: 'duplicate' },
    duplicate: { threads: [latest], nextCursor: 'older' },
    older: { threads: [older], nextCursor: 'last' },
    last: { threads: [{ threadId: 'attachments', name: 'Last chat', provider: 'codex' }], nextCursor: null },
  };
  await page.route('**/api/fleet', route => route.fulfill({ json: { hostName: 'Laptop', devices: [] } }));
  await page.route('**/api/threads?**', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor') || 'start';
    return route.fulfill({ json: pages[cursor] });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const open = () => button('Open conversations').click();
  const more = button('Load more conversations');
  await page.reload();
  await open();
  await button(latest.name).getByText('Laptop · codex').waitFor();
  await more.click();
  await button(older.name).getByText('Laptop · antigravity').waitFor();
  for (const chat of [older, latest, older]) {
    await button(chat.name).click();
    await page.getByRole('heading', { name: chat.name, exact: true }).waitFor();
    await page.getByRole('status', { name: 'Connected', exact: true }).waitFor();
    await page.waitForTimeout(650);
    await open();
    await button(older.name).waitFor();
    await button(latest.name).waitFor();
  }
  await more.click();
  await button('Last chat').waitFor();
  if (await more.count()) throw Error('Exhausted history reset its cursor');
  await page.reload();
  await page.getByRole('heading', { name: older.name, exact: true }).waitFor();
  await open();
  await page.locator('nav .thread-button').filter({ hasText: older.name }).waitFor();
}
