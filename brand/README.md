# DBG brand

Status: **provisional.** The mark below is in use for development. Atharv has not yet chosen the final identity, so do not treat it as adopted.

## The mark

A geometric **D** whose accent bar leaves the bowl, like a pin on a verified line. It stands for a product that names what a skill needs and how it is verified.

- Navy `#132040` and light `#E5EAF2` for the letter.
- Accent amber `#FCA311` for the bar. It is the only accent colour. Nothing is green, because nothing is called safe.
- Wordmark text uses Inter (700 for the name, 400 for the tagline).

## Files

| Path | Use |
| --- | --- |
| `svg/logomark-light.svg` | Mark on a white tile. Default for light surfaces. |
| `svg/logomark-dark.svg` | Mark on a navy tile. Default for dark surfaces. |
| `svg/logomark-mono.svg` | One colour via `currentColor`, no tile. |
| `svg/logomark-mono-white.svg` | Single white colour on dark backgrounds. |
| `svg/lockup-horizontal-*.svg` | Mark and product name, light, dark and mono. |
| `svg/wordmark-*.svg` | Product name only. |
| `svg/favicon.svg` | Favicon and touch-icon master. |
| `png/` | Exports at 16, 24, 32, 48, 180, 256 and 512 px, plus `favicon.ico`, `social-preview.png` (1280×640) and `og-image.png` (1200×630). |
| `concept-sheet.png` | The three concepts and the legibility test. |
| `tokens.json` | Colour tokens and the status of the mark. |

The text in the SVG wordmarks is live text in Inter, not outlines. Outline it before any print use.

## Legibility

Tested at 16, 24, 32 and 48 px on light, dark and mono backgrounds. The D stays readable at every size. At 16 px the accent bar is thin and blends into the bowl, so the favicon is the weakest point. It needs a bolder bar if the 16 px favicon is judged too faint.

## Changing the mark

1. Replace the geometry in `svg/logomark-*.svg` and `svg/favicon.svg`. The D path and the bar path are the same in every file.
2. Replace the colours in `tokens.json` and in those files together.
3. Re-export `png/`, then update `plugins/developers-became-god/assets/icon.png` (1024 px).

## Not done

- Trademark and resemblance search for the D monogram.
- Owner approval of the final mark, then the permanent adoption.
