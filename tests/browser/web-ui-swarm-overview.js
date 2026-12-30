// Run against the isolated web-ui-host fixture.
async page => {
  const groups = Array.from({ length: 15 }, (_, i) => ({
    id: 'group-' + i, managerThreadId: 'thread-' + i, lifecycle: 'active', revision: 1,
    name: i === 1 ? 'Custom team' : 'Team', project: 'owner/repo',
    members: Array.from({ length: i === 14 ? 0 : 3 }, (_, j) => ({
      threadId: 'worker-' + i + '-' + j, name: 'Worker ' + j, assignment: 'Test assignment'
    })),
  }));
  const writes = [];
  page.on('request', request => { if (request.method() === 'POST') writes.push(request.url()); });
  await page.route('**/api/threads?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const archived = params.get('archived') === 'true';
    const threads = groups.flatMap(({ managerThreadId: threadId }, i) => {
      if ((i === 14) !== archived || (i > 3 && params.get('limit') === '30')) return [];
      return [{ threadId, archived, name: i === 2 ? null : 'Manager ' + i,
        preview: 'Preview ' + i, provider: 'codex', cwd: 'owner/repo' }];
    });
    return route.fulfill({ json: { threads, nextCursor: null } });
  });
  await page.route('**/api/swarms', route => route.fulfill({ json: { groups } }));
  await page.route(/\/api\/swarms\/group-\d+$/, route => {
    const group = groups.find(g => route.request().url().endsWith('/' + g.id));
    return route.fulfill({ json: { group, manager: { state: 'idle' }, workers: [] } });
  });
  await page.setViewportSize({ width: 393, height: 802 });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Open conversations').click();
  await button('Open swarms').click();
  const cards = page.locator('.mapSummaries button');
  await cards.last().filter({ hasText: 'Manager 14' }).waitFor();
  const labels = await cards.allTextContents();
  if (labels.length !== 15 || !labels[0].includes('Manager 0') || !labels[1].includes('Custom team') ||
      !labels[2].includes('Preview 2') || !labels[9].includes('Manager 9')) throw Error(labels.join());
  const frame = page.locator('.mapFrame.folded');
  if (!await frame.evaluate(el => getComputedStyle(el).touchAction === 'pan-y' && el.scrollHeight > el.clientHeight))
    throw Error('Overview does not allow vertical scrolling');
  await page.mouse.move(160, 400);
  await page.mouse.wheel(0, 3000);
  await page.waitForFunction(() => document.querySelector(".mapFrame.folded").scrollTop > 0);
  await page.mouse.wheel(0, 3000);
  await page.waitForFunction(() => {
    const frame = document.querySelector('.mapFrame.folded');
    return frame.scrollTop > 0 && frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 1;
  });
  if (!await cards.last().evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.zoomPad').getBoundingClientRect().top))
    throw Error('Controls obscure the last team');
  await page.screenshot({path: '/tmp/swarm-overview-end.png'});
  await cards.last().click();
  await page.locator('.rootNode').getByText('Manager 14', { exact: true }).waitFor();
  await button('List').click();
  await page.locator('.tree button').filter({ hasText: 'Manager 14' }).waitFor();
  if (writes.length) throw Error('Overview triggered mutations ' + writes.join());
  return 'Scrolled through 15 teams, preserved custom names and resolved current and archived manager titles without writes';
}
