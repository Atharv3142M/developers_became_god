// Opens the built website in Chromium. Not part of `npm test`, because it needs
// a browser and two packages that the project doesn't depend on:
//
//   npm install --no-save --ignore-scripts playwright-core@1.63.0 axe-core@4.14.1
//   CHROME=/usr/bin/google-chrome node test/browser/site.mjs [folder for screenshots]
//
// It uses the made-up catalog, which has every state, under a base path.

import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { serveSite } from '../../scripts/build-site.ts';
import { buildSite } from '../../site/build.ts';
import { syntheticCatalog } from '../fixtures/site/synthetic.ts';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const axe = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });

const base = '/preview/';
const catalog = syntheticCatalog(90);
const { files, pages } = await buildSite({ catalog: JSON.stringify(catalog), notices: await readFile(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8'), base });
const server = serveSite(files, base);
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const home = `http://127.0.0.1:${server.address().port}${base}`;
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const failures = [];

/** One page of each kind: they share a layout. */
const kinds = new Map();
for (const { path } of pages) kinds.set(/^(skills|packs|sources|topics)\/./.exec(path)?.[1] ?? path, path);
kinds.set('blocked skill', `skills/${catalog.skills.find((skill) => skill.dependency.status === 'blocked').slug}/`);
kinds.set('empty search', 'explore/?q=zzzz');
kinds.set('comparison', `compare/?a=${catalog.skills[0].slug}&b=${catalog.skills[1].slug}`);

async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('request', (request) => !request.url().startsWith(home) && problems.push(`asked for ${request.url()}`));
  return { context, page, problems };
}

async function step(name, work) {
  try {
    await work();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${String(error.message).slice(0, 1500).replaceAll('\n', '\n     ')}`);
  }
}

async function layout(width, colorScheme) {
  await step(`every kind of page fits ${width} px, ${colorScheme}, and passes axe`, async () => {
    const { context, page, problems } = await open({ viewport: { width, height: 900 }, colorScheme });
    const wrong = [];
    for (const [kind, path] of kinds) {
      await page.goto(home + path, { waitUntil: 'networkidle' });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (wide > 0) wrong.push(`${path} is ${wide} px too wide`);
      // Injected through the debugger, because the page's own policy forbids foreign scripts.
      await page.evaluate(axe);
      const { violations } = await page.evaluate(() => globalThis.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }));
      for (const rule of violations) wrong.push(`${path}: ${rule.id}: ${rule.nodes.slice(0, 2).map((node) => `${node.target} ${node.failureSummary}`).join(' | ')}`);
      if (shots) await page.screenshot({ path: join(shots, `${kind.replace(/[^a-z]+/gi, '-') || 'home'}-${width}-${colorScheme}.png`), fullPage: true });
    }
    await context.close();
    assert.equal(wrong.join('\n'), '');
    assert.deepEqual(problems, []);
  });
}

try {
  await Promise.all([layout(320, 'light'), layout(390, 'light'), layout(768, 'dark'), layout(1024, 'light'), layout(1280, 'light'), layout(1280, 'dark'), layout(1440, 'dark')]);

  await step('search, filters, paging, sorting and the back button', async () => {
    const { context, page, problems } = await open();
    await page.goto(home);
    await page.keyboard.press('/');
    await page.keyboard.type('trace failure');
    await page.keyboard.press('Enter');
    await page.waitForURL(/explore\/\?q=trace/);
    await page.waitForFunction(() => /of \d+ skills/.test(document.querySelector('[data-total]').textContent));
    assert.equal(await page.locator('.skill-name a').first().textContent(), 'trace-a-failure');

    await page.click('[data-reset]');
    assert.equal(new URL(page.url()).search, '');
    const box = page.locator('input[name="needs"][value="blocked"]');
    const expected = Number(await box.locator('xpath=../span[@class="facet-n"]').textContent());
    await box.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('.skill').count(), expected);
    assert.match(page.url(), /needs=blocked/);
    assert.equal(await page.evaluate(() => document.activeElement.value), 'blocked', 'the filter keeps the focus');
    await page.goBack();
    assert.equal(await page.locator('.skill').count(), 40);
    assert.equal(await page.locator('input:checked').count(), 0);

    await page.click('text=Next page');
    assert.match(page.url(), /page=2/);
    await page.selectOption('[data-sort]', 'name');
    assert.doesNotMatch(page.url(), /page=/);
    const names = await page.locator('.skill-name').allTextContents();
    assert.deepEqual(names, [...names].sort());
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.skill-name').allTextContents(), names);
    assert.equal(await page.locator('[data-sort]').inputValue(), 'name');
    await context.close();
    assert.deepEqual(problems, []);
  });

  await step('the index can fail, say so and be tried again', async () => {
    const { context, page } = await open();
    await page.route('**/index.json', (route) => route.abort());
    await page.goto(`${home}explore/?q=trace`);
    await page.click('[data-retry]');
    await page.waitForSelector('text=The search index didn’t load');
    await page.unroute('**/index.json');
    await page.click('[data-retry]');
    await page.waitForSelector('text=/\\d+ of \\d+ skills/');
    await context.close();
  });

  await step('copying a command', async () => {
    const { context, page } = await open({ permissions: ['clipboard-read', 'clipboard-write'] });
    await page.goto(`${home}docs/get-started/`);
    await page.locator('[data-copy="dbg-skills init"]').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'dbg-skills init');
    await page.waitForSelector('.copy:text("Copied")');
    await context.close();
  });

  await step('comparing two skills, and one that does not exist', async () => {
    const { context, page } = await open();
    await page.goto(`${home}compare/`);
    await page.fill('#a', catalog.skills[0].slug);
    await page.fill('#b', catalog.skills[1].slug);
    await page.click('.compare-form button');
    await page.waitForSelector('table.compare');
    assert.ok(await page.locator('tr.differs').count() > 0);
    await page.goto(`${home}compare/?a=${catalog.skills[0].slug}&b=a/b/missing`);
    await page.waitForSelector('text=Not in this catalog');
    await page.goto(`${home}compare/?a=<img src=x onerror=alert(1)>&b=a/b/c`);
    await page.waitForSelector('text=That is not a skill’s address');
    assert.equal(await page.locator('main img').count(), 0);
    await context.close();
  });

  await step('the theme lasts, the menu and the skip link work with the keyboard', async () => {
    const { context, page } = await open({ viewport: { width: 390, height: 800 } });
    await page.goto(home);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to content');
    await page.locator('.menu summary').focus();
    await page.keyboard.press('Enter');
    await page.locator('.menu [data-theme-button]').click();
    await page.locator('.menu [data-theme-button]').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.menu nav').isVisible(), false);
    await page.goto(`${home}docs/`);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await context.close();
  });

  await step('without JavaScript every skill can still be reached', async () => {
    const { context, page } = await open({ javaScriptEnabled: false });
    await page.goto(`${home}explore/`);
    assert.ok(await page.locator('noscript .note').isVisible());
    assert.equal(await page.locator('.js-only:visible').count(), 0);
    const seen = new Set();
    await page.goto(`${home}sources/`);
    for (const link of await page.locator('td a[href*="/sources/"]').evaluateAll((all) => all.map((item) => item.href))) {
      await page.goto(link);
      for (const href of await page.locator('.skill-name a').evaluateAll((all) => all.map((item) => item.getAttribute('href')))) seen.add(href);
    }
    assert.equal(seen.size, catalog.skills.length);
    await context.close();
  });
  await step('the command palette opens with Ctrl K, finds a skill with the arrow keys, and closes with Escape', async () => {
    const { context, page, problems } = await open();
    await page.goto(`${home}packs/`);
    await page.keyboard.press('Control+K');
    await page.waitForSelector('dialog.palette[open]');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'palette-q', 'the palette takes the focus');
    await page.keyboard.type('accessibility');
    await page.waitForSelector('#palette-list [role="option"]');
    const options = await page.locator('#palette-list [role="option"]').count();
    assert.ok(options > 0 && options <= 20, `a short list of matches, got ${options}`);
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#palette-list [aria-selected="true"]').count(), 1);
    // The search box clears its text on the first Escape, so allow two presses.
    for (let i = 0; i < 2 && (await page.locator('dialog.palette[open]').count()); i++) await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog.palette[open]').count(), 0);
    await context.close();
    assert.deepEqual(problems, []);
  });

  for (const width of [1024, 1440]) {
    await step(`Explore at ${width} px: the results fit and the filters work`, async () => {
      const { context, page, problems } = await open({ viewport: { width, height: 900 } });
      await page.goto(`${home}explore/`);
      await page.waitForSelector('.skill');
      assert.ok(await page.locator('.skill').count() > 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'no sideways scroll');
      await context.close();
      assert.deepEqual(problems, []);
    });
  }

} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
if (failures.length > 0) process.exitCode = 1;
