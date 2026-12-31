# Outlines the DBG wordmark and tagline as SVG path data, so the SVG does not depend on installed fonts.
# Needs fonttools, brotli and uharfbuzz (dev tool, not run by npm). Writes brand/source/wordmark-paths.json.
import json, sys, os
from io import BytesIO
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
import uharfbuzz as hb

here = os.path.dirname(os.path.abspath(__file__))
font_path = os.path.join(here, '..', 'fonts', 'atkinson-hyperlegible-next.woff2')

def instance(weight):
    f = TTFont(font_path)
    if 'fvar' in f:
        f = instancer.instantiateVariableFont(f, {'wght': weight})
    buf = BytesIO(); f.flavor = None; f.save(buf); return buf.getvalue()

def outline(text, size, weight):
    data = instance(weight)
    blob = hb.Blob(data)
    face = hb.Face(blob); font = hb.Font(face)
    upem = face.upem
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    hb.shape(font, buf, {'kern': True, 'liga': True})
    tt = TTFont(BytesIO(data)); gs = tt.getGlyphSet(); order = tt.getGlyphOrder()
    scale = size / upem
    x = 0.0; parts = []
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        name = order[info.codepoint]
        pen = SVGPathPen(gs, ntos=lambda v: ('%.2f' % v).rstrip('0').rstrip('.'))
        tp = TransformPen(pen, (scale, 0, 0, -scale, x + pos.x_offset * scale, -pos.y_offset * scale))
        gs[name].draw(tp)
        parts.append(pen.getCommands())
        x += pos.x_advance * scale
    return {'d': ' '.join(p for p in parts if p), 'width': round(x, 2), 'size': size, 'weight': weight}

out = {
  'name': outline('Developers Became God', 44, 700),
  'name_lockup': outline('Developers Became God', 34, 700),
  'tagline_lockup': outline('Skill registry and project manager', 20, 400),
  'tagline': outline('Discover better skills. Know what you install.', 64, 700),
  'banner_sub': outline('Developers Became God', 26, 400),
  'og_sub': outline('A registry and project manager for coding-agent skills', 26, 400),
}
dst = os.path.join(here, '..', 'source', 'wordmark-paths.json')
json.dump(out, open(dst, 'w'), indent=1)
print('wrote', dst, {k: v['width'] for k, v in out.items()})
