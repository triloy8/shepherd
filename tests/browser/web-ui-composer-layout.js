// Run against the isolated web-ui-host fixture using playwright-cli run-code.
async (page) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/conversations/*/settings", async route => {
    const response = await route.fetch();
    const settings = await response.json();
    settings.model.currentModel = "gpt-6.3-astra-long-model-name";
    await route.fulfill({ response, json: settings });
  });
  await page.goto('http://127.0.0.1:8799');
  await page.getByRole('button', { name: 'Open conversations', exact: true }).click();
  await page.getByRole('button', { name: 'A new home for Shepherd', exact: true }).click();
  await page.getByRole('status', { name: 'Connected', exact: true }).waitFor();
  const input = page.getByRole('textbox', { name: 'Message Shepherd', exact: true });
  await page.locator(".model-choice", { hasText: "gpt-6.3-astra" }).waitFor();
  const row = page.locator('.composer-actions');
  await input.fill('');
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight === 44);
  const geometry = await row.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { height: r.height, buttons: [...el.querySelectorAll('button')].map(b => b.getBoundingClientRect().height) };
  });
  if (geometry.height !== 60 || geometry.buttons.some(h => h !== 44)) throw Error(JSON.stringify(geometry));
  await page.screenshot({ path: '/tmp/shepherd-chatbox-compact-mobile.png' });
  await input.fill('A longer draft should wrap across multiple lines on a phone while the plus and send controls stay beneath the text.');
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight > 44);
  const belowText = await page.locator('.shepherd-composer').evaluate(el => el.querySelector('.composer-actions').getBoundingClientRect().top >= el.querySelector('textarea').getBoundingClientRect().bottom);
  if (!belowText) throw Error('Expanded actions overlap text');
  await page.screenshot({ path: '/tmp/shepherd-chatbox-expanded-mobile.png' });
  await page.getByLabel("Choose images", { exact: true }).setInputFiles("/tmp/shepherd-image-input-fixtures/only.png");
  await page.getByRole("button", { name: "View only.png" }).waitFor();
  await input.fill("What is happening here");
  for (const width of [393, 320, 430, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const layout = await page.locator(".composer-dock").evaluate(el => {
      const rect = selector => el.querySelector(selector).getBoundingClientRect();
      const form = rect(".shepherd-composer");
      const buttons = [".attach-button", ".model-choice", ".preview-choice", ".context-choice", ".send-button"].map(rect);
      return {
        fullWidth: rect("textarea").width >= form.width - 32,
        leftAligned: rect(".composer-images").left - form.left < 18 && buttons[0].left - form.left < 18,
        separate: buttons.every((b, i) => b.width >= 44 && (!i || b.left >= buttons[i-1].right)),
        visible: buttons.every(b => b.left >= form.left && b.right <= form.right && b.top >= rect("textarea").bottom),
      };
    });
    if (Object.values(layout).includes(false)) throw Error(width + " " + JSON.stringify(layout));
    if (width === 393) await page.screenshot({path: "/tmp/shepherd-attachment-393.png"});
  }
  await page.getByRole("button", { name: "Remove only.png" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await input.fill('First line\nSecond line');
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight > 44);
  await input.fill('Short');
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight === 44);
  await input.fill('A very long draft line\n'.repeat(40));
  if (!await input.evaluate(el => el.scrollHeight > el.clientHeight)) throw Error('Long draft does not scroll');
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Mobile overflow');
  await input.fill('');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight === 44);
  await page.screenshot({ path: '/tmp/shepherd-chatbox-desktop.png' });
  await input.fill('This draft fits on desktop and wraps when the viewport narrows.');
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight === 44);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight > 44);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.querySelector('.shepherd-composer textarea').clientHeight === 44);
  await input.fill('');
  await page.unroute("**/api/conversations/*/settings");
  return geometry;
}
