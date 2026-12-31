# DBG brand

Status: **provisional.** The mark is the **Pinned D**, refined from round 2. Atharv chose the concept, but the final identity is adopted only after his approval of the completed brand set.

## The mark

A D monogram with an outlined amber pin inside its counter. The pin is a commit node: a pinned commit sits inside the name.

- Light: page `#fbfbfa`, ink `#1d2025`, amber pin `#fca311` with a 2-unit ink outline, which lifts the pin's edge contrast on the light page.
- Dark: page `#0f1113`, ink `#ebe8e1`, amber pin `#f2b35a`, no outline.
- Type: Atkinson Hyperlegible Next. Atkinson Hyperlegible Mono is for commands and hashes only.
- Amber is the only accent. Nothing is green.

## Refinements considered

- `refinements/r1-larger-pin-ring.svg`: **chosen.** The pin is larger and outlined on light. It holds at 16 px and keeps the D's silhouette.
- `refinements/r2-amber-knockout.svg`: rejected. An amber D with a knocked-out pin loses the pin entirely, and reads as a plain D.
- `refinements/r3-pin-on-stem.svg`: rejected. The stem makes the letter read as an E or C.

## Single source

All geometry and colours are in `source/mark.json`. To change the mark, edit that file, then:

    node brand/build.cjs            # writes svg/
    node brand/tools/export.cjs     # writes png/ (needs Playwright and Chromium)
    convert png/favicon-16.png png/favicon-32.png png/favicon-48.png png/favicon.ico

## Files

| Path | Use |
| --- | --- |
| `svg/logomark-light.svg`, `svg/logomark-dark.svg` | Mark on light and dark pages. |
| `svg/logomark-mono.svg` | One colour via `currentColor`, no tile. |
| `svg/favicon.svg` | Ink tile with a page-coloured D and amber pin. Favicon, touch icon and app-icon master. |
| `svg/lockup-horizontal-*.svg`, `svg/wordmark-*.svg` | Name lockups with outlined text, so no font is needed to render them. |
| `png/` | Exports from 16 to 1024 px, `favicon.ico`, `apple-touch-icon-180.png`, `og-image.png` (1200×630), `social-preview.png` (1280×640), `readme-banner.png` (1600×400). |
| `github/` | Avatar (512 px), social preview, and the owner steps in `github/STEPS.md`. |
| `concept-sheet.png` | Refinement comparison at 16 to 48 px in light, dark and mono. |

## Legibility and contrast

Tested at 16, 24, 32 and 48 px on light, dark and mono. The D holds at every size, and the pin is visible at 24 px and up. At 16 px the pin is a small square, so use the favicon tile there.

The amber pin is about 2:1 against the light page. The outline is there to carry the edge. The letter itself carries the identity, so do not rely on the pin alone to convey meaning.

## Visual similarity check (not a trademark clearance)

Checked side by side at the same 64 px, in colour and in one colour, against 16 developer-tool marks: Docker, Datadog, Deno, DigitalOcean, Dropbox, D-Wave, GitHub, Vercel, Linear, npm, Agent Skills, Dependabot, DuckDB, Dart, Dynatrace and Django. The marks came from Simple Icons, and the sheet is kept outside the repository, in the project files.

Result: none is close. The pinned D shares no silhouette with them. The nearest ideas are D-Wave's dots and Dart's angled facets, but neither is close. This is a visual check on 16 marks, not a search of every D monogram, and it is not a trademark clearance. A trademark search is still needed before adoption.

## Not done

- A trademark search.
- Owner approval of the final mark.
