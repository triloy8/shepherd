async page => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: 'Open conversations' }).click();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Start a conversation', exact: true }).click();
  const newDialog = page.getByRole('dialog');
  await newDialog.getByLabel('Project', { exact: true }).fill('owner/mobile-overflow');
  await newDialog.getByRole('button', { name: 'Create conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Conversation menu', exact: true }).waitFor();
  const composer = page.getByRole('textbox', { name: 'Message Shepherd' });
  await composer.fill('Review the inbox with a small team.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByText('Connected', { exact: true }).waitFor();
  await composer.fill('Yes, use that team.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const ready = await page.waitForFunction(async () => {
    const response = await fetch('/api/swarms');
    const groups = (await response.json()).groups;
    const selected = JSON.parse(localStorage.getItem('shepherd.selection') || 'null');
    const group = groups.find(group => group.lifecycle === 'active' && group.managerThreadId === selected?.threadId);
    return group?.members.length === 3 && group.members.every(member => member.dispatches?.length && member.dispatches.every(receipt => receipt.status === 'sent')) ? group : false;
  });
  const group = await ready.jsonValue();
  if (!group) throw new Error('No active group');
  const assignment = 'A'.repeat(4096);
  const add = await page.evaluate(async ({ id, revision, assignment }) => {
    const response = await fetch('/api/swarms/' + id + '/members', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision, name: 'LongAssignment3', assignment }) });
    return { status: response.status, body: await response.json() };
  }, { id: group.id, revision: group.revision, assignment });
  if (add.status !== 201) throw new Error(JSON.stringify(add));
  await page.getByRole('button', { name: 'Conversation menu' }).click();
  await page.getByRole('menuitem', { name: 'View swarm' }).click();
  await page.locator('.scope').getByText('4 workers', { exact: true }).waitFor();
  const graph = page.getByRole('region', { name: 'Swarm graph' });
  const card = graph.locator('.agentNode').filter({ hasText: 'LongAssignment3' });
  await card.waitFor();
  for (const width of [320, 393, 1280, 320]) {
    await page.setViewportSize({ width, height: 802 });
    await page.waitForFunction(portrait => !!document.querySelector('.mapWorld.stacked') === portrait, width < 500);
    const layout = await graph.evaluate(frame => {
      const area = frame.getBoundingClientRect();
      const cards = [...frame.querySelectorAll('.agentNode')];
      const rects = cards.map(node => node.getBoundingClientRect());
      return {
        count: cards.length,
        smallest: Math.min(...rects.map(r => r.height)),
        contained: rects.every(r => r.left >= area.left && r.right <= area.right && r.top >= area.top && r.bottom <= area.bottom),
        separate: rects.every((a, i) => rects.slice(i + 1).every(b =>
          a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)),
        labels: cards.every(node => [...node.children].every(child => {
          const label = child.getBoundingClientRect(), box = node.getBoundingClientRect();
          return label.left >= box.left && label.right <= box.right &&
            (child.scrollWidth <= child.clientWidth || getComputedStyle(child).overflowX === 'hidden');
        })),
      };
    });
    if (layout.count !== 5 || layout.smallest < 60 || !layout.contained || !layout.separate || !layout.labels)
      throw Error(width + ' ' + JSON.stringify(layout));
    if (width === 393) await page.screenshot({path: '/tmp/swarm-fit-phone.png'});
  }
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Fit graph' }).click();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const entry = page.locator('.tree li button').filter({ hasText: 'LongAssignment3' });
  await entry.waitFor();
  for (const width of [393, 1280, 320]) {
    await page.setViewportSize({ width, height: 802 });
    const fits = await entry.evaluate(row => {
      const identity = row.querySelector('span').getBoundingClientRect();
      const status = row.querySelector('.status').getBoundingClientRect();
      const task = row.querySelector('.assignment-preview').getBoundingClientRect();
      return identity.width >= 90 && identity.left >= row.getBoundingClientRect().left &&
        identity.right <= status.left && task.top >= Math.max(identity.bottom, status.bottom) &&
        task.height > 0 && task.height <= 42 && row.scrollWidth <= row.clientWidth;
    });
    if (!fits) throw Error('Worker list layout failed at ' + width);
    if (width === 393) await page.screenshot({path: '/tmp/roster-phone.png'});
  }
  await entry.click();
  const worker = page.getByRole('dialog', { name: 'LongAssignment3', exact: true });
  await worker.waitFor();
  await worker.getByText(assignment, { exact: true }).first().waitFor();
  const dimensions = await worker.evaluate(element => ({ dialogWidth: element.clientWidth, dialogScrollWidth: element.scrollWidth, documentWidth: document.documentElement.scrollWidth, innerWidth }));
  if (dimensions.dialogScrollWidth > dimensions.dialogWidth || dimensions.documentWidth > dimensions.innerWidth) throw new Error(JSON.stringify(dimensions));
  return dimensions;
}
