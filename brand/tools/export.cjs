// Exports PNGs from brand/svg and brand/source/mark.json. Dev tool, not run by npm.
// Needs Playwright with a local Chromium: node brand/tools/export.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const src = JSON.parse(fs.readFileSync(path.join(root, 'source', 'mark.json'), 'utf8'));
const P = src.palette;
const out = path.join(root, 'png');
const fontUrl = 'file://' + path.join(root, 'fonts', 'atkinson-hyperlegible-next.woff2');
const fontCss = `@font-face{font-family:"${src.type.sans}";src:url("${fontUrl}") format("woff2");font-weight:200 800}`;
const svgText = f => fs.readFileSync(path.join(root, 'svg', f), 'utf8');
const sized = (s, w, h) => s.replace('<svg ', `<svg width="${w}" height="${h}" `);
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage({ deviceScaleFactor: 1 });
  const page = async (html, w, h, file, transparent = true) => {
    await p.setViewportSize({ width: w, height: h });
    await p.setContent(`<html><head><style>${fontCss}body{margin:0}</style></head><body style="background:transparent">${html}</body></html>`, { waitUntil: 'load' });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(out, file), omitBackground: transparent, clip: { x: 0, y: 0, width: w, height: h } });
  };
  const fav = svgText('favicon.svg');
  for (const s of [16, 24, 32, 48, 64, 180, 256, 512, 1024]) {
    const name = s === 180 ? 'apple-touch-icon-180.png' : `favicon-${s}.png`;
    await page(`<div style="width:${s}px;height:${s}px">${sized(fav, s, s)}</div>`, s, s, name);
  }
  await page(`<div>${sized(svgText('logomark-light.svg'), 512, 512)}</div>`, 512, 512, 'logomark-light-512.png');
  await page(`<div style="background:${P.dark.page}">${sized(svgText('logomark-dark.svg'), 512, 512)}</div>`, 512, 512, 'logomark-dark-512.png');
  await page(`<div style="color:${P.light.ink}">${sized(svgText('logomark-mono.svg'), 512, 512)}</div>`, 512, 512, 'logomark-mono-512.png');
  await page(`<div>${sized(svgText('lockup-horizontal-light.svg'), 1120, 192)}</div>`, 1120, 192, 'lockup-horizontal-light.png');
  await page(`<div style="background:${P.dark.page}">${sized(svgText('lockup-horizontal-dark.svg'), 1120, 192)}</div>`, 1120, 192, 'lockup-horizontal-dark.png', false);
  // Social and Open Graph cards in the dark palette, with the new headline.
  const card = (w, h, file) => page(`<div style="width:${w}px;height:${h}px;background:${P.dark.page};color:${P.dark.ink};font-family:'${src.type.sans}',sans-serif;position:relative;box-sizing:border-box;padding:${Math.round(h * .09)}px">
    <div style="display:flex;align-items:center;gap:${Math.round(h * .03)}px;font-weight:700;font-size:${Math.round(h * .045)}px">${sized(svgText('logomark-dark.svg'), Math.round(h * .16), Math.round(h * .16))}<span>${src.type.name}</span></div>
    <div style="position:absolute;left:${Math.round(h * .09)}px;bottom:${Math.round(h * .2)}px;width:${Math.round(w * .8)}px;font-weight:700;font-size:${Math.round(h * .085)}px;line-height:1.08;letter-spacing:-1px">${src.type.tagline}</div>
    <div style="position:absolute;left:${Math.round(h * .09)}px;bottom:${Math.round(h * .09)}px;font-size:${Math.round(h * .04)}px;color:${P.dark.quiet}">A registry and project manager for coding-agent skills</div></div>`, w, h, file, false);
  await card(1200, 630, 'og-image.png');
  await card(1280, 640, 'social-preview.png');
  // README banner: wide, same dark palette.
  await page(`<div style="width:1600px;height:400px;background:${P.dark.page};color:${P.dark.ink};font-family:'${src.type.sans}',sans-serif;display:flex;align-items:center;gap:56px;padding:0 96px;box-sizing:border-box">${sized(svgText('logomark-dark.svg'), 200, 200)}<div><div style="font-weight:700;font-size:64px;letter-spacing:-1px">${src.type.tagline}</div><div style="font-size:26px;color:${P.dark.quiet};margin-top:14px">${src.type.name}</div></div></div>`, 1600, 400, 'readme-banner.png', false);
  await b.close();
  console.log('exported PNGs to', out, fs.readdirSync(out).length);
})().catch(e => { console.error(e); process.exit(1); });
