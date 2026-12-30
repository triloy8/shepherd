// Run against the isolated web-ui-host fixture.
async page => {
  const groups = Array.from({ length: 15 }, (_, i) => ({
    id: 'group-' + i, managerThreadId: 'thread-' + i, lifecycle: i === 13 ? 'closed' : 'active', revision: 1,
    updatedAt: new Date(Date.UTC(2026, 1, i + 1)).toISOString(),
    name: i === 1 ? 'Custom team' : 'Team', project: 'owner/repo',
    members: Array.from({ length: i === 14 ? 0 : 3 }, (_, j) => ({
      threadId: 'worker-' + i + '-' + j, name: 'Worker ' + j, assignment: 'Test assignment',
      retiredAt: i === 13 && j === 0 ? '2026-02-13' : undefined,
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
    const workers = group.members.map((member, j) => ({
      threadId: member.threadId, state: group.id === 'group-0' ? 'running' : 'completed',
      pendingApprovals: group.id === 'group-1' && j === 0 ? 1 : 0,
      backgroundTaskCount: group.id === 'group-2' ? 1 : 0,
      lastActivityAt: group.id === 'group-4' ? '2026-03-01T10:30:00Z' : undefined,
    }));
    return route.fulfill({ json: { group, manager: { state: 'idle' }, workers } });
  });
  await page.setViewportSize({ width: 393, height: 802 });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Open conversations').click();
  await button('Open swarms').click();
  const scope = page.locator('select[aria-label="Focus swarm"]');
  await page.locator('.scope strong').filter({ hasText: 'Active swarms' }).waitFor();
  await page.waitForFunction(() => document.querySelector('option[value="history"]')?.textContent === 'History · 12');
  const counts = await scope.locator('optgroup').first().locator('option').allTextContents();
  if (counts.join() !== 'Active swarms · 3,Needs attention · 1,History · 12,All swarms · 15') throw Error(counts.join());
  await scope.selectOption('attention');
  await button('1 review').waitFor();
  await scope.selectOption('history');
  const past = page.locator('.swarmHistory button');
  await past.first().filter({ hasText: 'Manager 4' }).waitFor();
  await past.nth(1).filter({ hasText: 'Empty' }).waitFor();
  await page.screenshot({path: '/tmp/swarm-history.png'});
  await past.nth(2).filter({ hasText: 'Closed' }).click();
  await page.getByText('This team is closed.', {exact: false}).waitFor();
  await button('List').click();
  await page.locator('.tree button').filter({hasText: 'Worker 0'}).waitFor();
  await button('Hide retired').click();
  await page.locator('.tree button').filter({ hasText: 'Worker 0' }).waitFor({ state: 'hidden' });
  await button('Graph').click();
  await button('Back to History').click();
  await past.last().scrollIntoViewIfNeeded();
  if (!await page.locator('.swarmHistory').evaluate(el => el.scrollTop > 0)) throw Error('History cannot scroll');
  await scope.selectOption('all');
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
  return 'Verified filters, history order, closed and retired workers, mobile scrolling and 15 team titles without writes';
}
