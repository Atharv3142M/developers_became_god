// Generates the DBG mark and lockups as SVG from brand/source/mark.json. No dependencies.
'use strict';
const fs = require('fs');
const path = require('path');
const src = JSON.parse(fs.readFileSync(path.join(__dirname, 'source', 'mark.json'), 'utf8'));
const out = path.join(__dirname, 'svg');
const { letter, pin } = src.geometry;
const P = src.palette;
const SANS = `'${src.type.sans}', Inter, Helvetica, Arial, sans-serif`;

// Pinned D on a 64 grid: the D letter, and a pin inside its counter.
function letterSvg(c, { tile, tileFill }) {
  const bg = tile ? `<rect width="64" height="64" rx="12" fill="${tileFill}"${c.ring && tile === 'ring' ? ` stroke="${c.ring}" stroke-width="1"` : ''}/>` : '';
  const edge = c.outline ? ` stroke="${c.outline}" stroke-width="2"` : '';
  return `${bg}<path fill="${c.ink}" fill-rule="evenodd" d="${letter}"/><rect x="${pin.x}" y="${pin.y}" width="${pin.w}" height="${pin.h}" fill="${c.pin}"${edge}/>`;
}
const svg = (vb, body, w, h) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${w ? ` width="${w}" height="${h}"` : ''}>${body}</svg>`;

const files = {};
// Mark on the light page: ink letter, amber pin. The pin is low contrast on the light page, so use the dark tile for small uses.
files['logomark-light.svg'] = svg('0 0 64 64', letterSvg(P.light, { tile: 'ring', tileFill: P.light.page }));
files['logomark-dark.svg'] = svg('0 0 64 64', letterSvg(P.dark, { tile: 'ring', tileFill: P.dark.page }));
files['logomark-mono.svg'] = svg('0 0 64 64', `<path fill="currentColor" fill-rule="evenodd" d="${letter}"/><rect x="${pin.x}" y="${pin.y}" width="${pin.w}" height="${pin.h}" fill="currentColor"/>`);
// App icon and favicon: the ink tile with a page-coloured letter and an amber pin. Holds at 16 px.
files['favicon.svg'] = svg('0 0 64 64', `<rect width="64" height="64" rx="12" fill="${P.light.ink}"/><path fill="${P.light.page}" fill-rule="evenodd" d="${letter}"/><rect x="${pin.x}" y="${pin.y}" width="${pin.w}" height="${pin.h}" fill="${P.light.pin}"/>`);

// Wordmark and tagline are outlines from source/wordmark-paths.json (brand/tools/outline.py), so no font is needed.
const WP = JSON.parse(fs.readFileSync(path.join(__dirname, 'source', 'wordmark-paths.json'), 'utf8'));
const path_ = (d, fill, x, y) => `<path transform="translate(${x} ${y})" fill="${fill}" d="${d}"/>`;
function lockup(c, sub) {
  return svg('0 0 560 96', `<g transform="scale(1.5)">${letterSvg(c, { tile: false })}</g>
  ${path_(WP.name_lockup.d, c.ink, 112, 46)}
  ${path_(WP.tagline_lockup.d, sub, 112, 74)}`);
}
files['lockup-horizontal-light.svg'] = lockup(P.light, P.light.quiet);
files['lockup-horizontal-dark.svg'] = lockup(P.dark, P.dark.quiet);
files['lockup-horizontal-mono.svg'] = lockup({ ink: 'currentColor', pin: 'currentColor' }, 'currentColor');
const word = (c) => svg('0 0 ' + Math.ceil(WP.name.width) + ' 60', path_(WP.name.d, c.ink, 0, 44));
files['wordmark-light.svg'] = word(P.light);
files['wordmark-dark.svg'] = word(P.dark);

fs.mkdirSync(out, { recursive: true });
for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(out, name), data + '\n');
console.log('wrote', Object.keys(files).length, 'SVG files to', out);
