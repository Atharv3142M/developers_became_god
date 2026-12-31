# DBG brand

Status: **provisional.** The mark is the recommended "Pinned D" from round 2. Atharv has not chosen a final mark, so do not treat it as adopted.

## The mark

A D monogram with an amber pin inside its counter: a pinned commit sits inside the name. The palette and type are the website's tokens, so the brand and the site match.

- Light: page `#fbfbfa`, ink `#1d2025`, amber pin `#fca311`.
- Dark: page `#0f1113`, ink `#ebe8e1`, amber pin `#f2b35a`.
- Type: Atkinson Hyperlegible Next. Mono (Atkinson Hyperlegible Mono) is for commands and hashes only.
- The amber pin is the only accent. Nothing is green.

Contrast: the amber pin on the light page is about 2:1, so it works as a detail on dark tiles. Use the dark tile (`favicon.svg`, `logomark-dark`) for small sizes, and do not rely on the pin alone to carry meaning.

## Single source

All geometry and colours are in `source/mark.json`. To switch to another concept, change `geometry` there, then:

    node brand/build.cjs            # writes svg/
    node brand/tools/export.cjs     # writes png/ (needs Playwright and Chromium)
    convert png/favicon-16.png png/favicon-32.png png/favicon-48.png png/favicon.ico

`fonts/` holds the Atkinson Hyperlegible Next file used by the export, under the SIL Open Font License (`fonts/OFL.txt`).

## Files

| Path | Use |
| --- | --- |
| `svg/logomark-light.svg` | Mark on the light page. |
| `svg/logomark-dark.svg` | Mark on the dark page. |
| `svg/logomark-mono.svg` | One colour via `currentColor`, no tile. |
| `svg/favicon.svg` | Ink tile with a page-coloured D and amber pin. Favicon and touch-icon master. |
| `svg/lockup-horizontal-*.svg`, `svg/wordmark-*.svg` | Name lockups. The SVG text is live text in Atkinson, not outlines. |
| `png/` | Exports at 16 to 1024 px, `favicon.ico`, `apple-touch-icon-180.png`, `og-image.png` (1200×630), `social-preview.png` (1280×640), `readme-banner.png` (1600×400). |
| `concept-sheet.png` | Round 2 concepts on the website tokens, with legibility at 16 to 48 px. |

## Legibility

Tested at 16, 24, 32 and 48 px on light, dark and mono. The D holds at every size. The pin is the weakest detail at 16 px.

## Not done

- Trademark and resemblance search for the D monogram.
- Owner approval of the final mark, then permanent adoption.
- Outlined wordmark for print use.
