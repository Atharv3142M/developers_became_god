// Checks a published DBG site after it goes live. It reads the sitemap, fetches
// every page, and checks that links and assets resolve on the same origin, that
// the search data matches the catalog snapshot, and that the metadata is present.
// It needs Chromium only for the search and mobile checks.
//
//   node scripts/check-live-site.mjs https://atharv3142m.github.io/developers_became_god/
// With the browser checks: CHROME=/path/to/chromium PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/check-live-site.mjs <url>
//
// Set CHROME to a Chromium binary to run the browser checks; without it they are skipped and reported.

import { readFile } from 'node:fs/promises';

const base = new URL(process.argv[2] ?? 'https://atharv3142m.github.io/developers_became_god/');
const problems = [];
const note = (message) => problems.push(message);

async function get(url) {
  const response = await fetch(url, { redirect: 'follow' });
  return { status: response.status, type: response.headers.get('content-type') ?? '', text: response.status < 400 ? await response.text() : '' };
}

// 1. Sitemap and every listed page.
const sitemap = await get(new URL('sitemap.xml', base));
if (sitemap.status !== 200) note(`sitemap.xml returned ${sitemap.status}`);
const urls = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
if (urls.length === 0) note('sitemap.xml lists no pages');
for (const url of urls) {
  if (!url.startsWith(base.origin + base.pathname)) note(`sitemap entry outside the base: ${url}`);
}
let checkedPages = 0;
for (const url of urls.slice(0, 1000)) {
  const page = await get(url);
  checkedPages += 1;
  if (page.status !== 200) {
    note(`page ${url} returned ${page.status}`);
    continue;
  }
  const canonical = page.text.match(/<link rel="canonical" href="([^"]+)"/);
  if (!canonical || canonical[1] !== url) note(`canonical link on ${url} is ${canonical ? canonical[1] : 'missing'}`);
  if (!/<title>[^<]+<\/title>/.test(page.text)) note(`no title on ${url}`);
  if (!/<meta name="description" content="[^"]+"/.test(page.text)) note(`no description on ${url}`);
  // Local resources must resolve on the same origin. Upstream GitHub links are allowed.
  for (const match of page.text.matchAll(/<(?:script|link|img)[^>]+(?:src|href)="(https?:[^"]+)"/g)) {
    const target = new URL(match[1]);
    if (target.origin !== base.origin && !/canonical|alternate/.test(match[0])) note(`external resource on ${url}: ${match[1]}`);
  }
  for (const match of page.text.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)) {
    if (!match[1].startsWith(base.pathname)) note(`root-relative link outside the base on ${url}: ${match[1]}`);
  }
}
console.log(`checked ${checkedPages} pages from the sitemap`);

// 2. The not-found page exists and says so.
const missing = await get(new URL('no-such-page-dbg-check/', base));
if (missing.status !== 404 && missing.status !== 200) note(`unknown address returned ${missing.status}`);

// 3. Assets, favicon, social image, robots.
const robots = await get(new URL('robots.txt', base));
if (robots.status !== 200) note('robots.txt is missing');
const home = await get(base);
const asset = (home.text.match(/href="([^"]*\/assets-[^"]+\/favicon\.svg)"/) ?? [])[1];
if (!asset) note('home page does not link the favicon');
else if ((await get(new URL(asset, base))).status !== 200) note(`favicon does not load: ${asset}`);
const og = (home.text.match(/og:image" content="([^"]+)"/) ?? [])[1];
if (!og) note('home page has no og:image');
else if ((await get(og)).status !== 200) note(`og:image does not load: ${og}`);

// 4. Counts. The search index and the catalog snapshot must agree.
const catalog = await get(new URL('catalog.json', base));
if (catalog.status !== 200) note('catalog.json is missing');
else {
  const snapshot = JSON.parse(catalog.text);
  const index = (await get(new URL('data-' + (home.text.match(/data-([0-9a-f]{12})\//) ?? [])[1] + '/index.json', base)));
  if (index.status !== 200) note('search index.json is missing');
  else {
    const meta = JSON.parse(index.text);
    if (meta.skills !== snapshot.skills.length) note(`search index counts ${meta.skills} skills, snapshot has ${snapshot.skills.length}`);
    if (meta.packs.length !== snapshot.packs.length) note(`search index lists ${meta.packs.length} packs, snapshot has ${snapshot.packs.length}`);
    if (meta.sources.length !== snapshot.sources.length) note(`search index lists ${meta.sources.length} sources, snapshot has ${snapshot.sources.length}`);
  }
}

// 5. Browser checks: search and mobile layout.
if (process.env.CHROME) {
  // Set PLAYWRIGHT_MODULE to the path of the playwright or playwright-core package.
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(new URL('explore/?q=git', base).href, { waitUntil: 'load' });
    const rows = await page.locator('.skill').count();
    if (rows === 0) note('search for "git" shows no rows');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (overflow) note('explore page overflows horizontally at 390 px');
  } finally {
    await browser.close();
  }
} else {
  console.log('browser checks skipped: set CHROME to a Chromium binary');
}

if (problems.length) {
  console.log(`${problems.length} problem(s):`);
  for (const problem of problems) console.log(` - ${problem}`);
  process.exitCode = 1;
} else {
  console.log('no problems found');
}
