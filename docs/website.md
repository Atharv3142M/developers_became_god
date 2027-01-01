# Website

The public website shows the catalog: which skills exist, what each one needs, what checks found and what nobody has checked. It is made of static files. **It is not published anywhere yet.** Publishing is the owner's decision.

The code lives on the branch `website`, not on `main`.

## Run it

```sh
git switch website
node scripts/build-site.ts --serve
```

Open http://127.0.0.1:4180/. This needs Node.js 22.18 or later and no other package.

| Option | Meaning |
| --- | --- |
| `--catalog <file>` | The snapshot to show. Without it, `site/catalog.json`. |
| `--out <folder>` | Where the files go. Without it, `dist/site`. A folder that this script didn't make is refused. |
| `--base <path>` | The path that the site is served under, such as `/developers_became_god/`. |
| `--origin <address>` | The public address, such as `https://example.org`. It adds canonical links and preview images. |
| `--indexable` | Lets search engines list the site and writes a sitemap. Without it every page asks them not to. |
| `--serve`, `--port <n>` | Shows the result on this computer only. |

To see every state that a skill can have, use the made-up test data. Each page then says so:

```sh
node scripts/build-site.ts --catalog test/fixtures/site/catalog.json --serve
```

## Data

`site/catalog.json` is a `dbg.catalog/v1` snapshot of the bundled demo registry: 42 skills from three repositories. It was made by the catalog exporter, which is not on `main` yet. It has no license evidence for two of the sources, no check times and no security scans, and the pages say so.

A snapshot that doesn't hold together is refused as a whole, and the last built site stays. The site links the snapshot that it shows, with its hash, in the footer.

## Tests

`npm test` checks links, headings, escaping of hostile text, search, refused snapshots and equal output for equal input.

`test/browser/site.mjs` opens the site in Chromium at 320, 390, 768 and 1280 pixels, light and dark. It runs axe and goes through search, filters, the back button, copying, comparing, keyboard use, a failed download and no JavaScript. Its first lines say how to run it. An axe pass is not a full accessibility review: nobody has tried the site with a screen reader yet.

## Publish it

Nothing here publishes by itself. The workflow `site.yml` builds and tests each change to `website`, and keeps the built site as a download for 14 days.

GitHub Pages fits: the repository is public and the site is static. Once the owner agrees:

1. Approve or replace the drafts on the privacy, terms and contact pages.
2. In the repository settings, under **Pages**, choose **GitHub Actions** as the source.
3. Add a deploy job to `site.yml` with `actions/deploy-pages`, only the permissions `pages: write` and `id-token: write`, and an environment that the owner has to approve.
4. Build with `--base /developers_became_god/ --origin https://atharv3142m.github.io`. Add `--indexable` when search engines may list it.

To take it back, switch Pages off in the same settings.

Any other static host works too. Serve `404.html` for unknown addresses. Files under `assets-…` and `data-…` never change, so they can be cached for a year. Everything else should be checked again on each visit.

## Security evidence

`node scripts/sync-security.ts --from <commit on main>` copies `catalog/security.json` from that exact commit into `site/catalog.json`. The file has no snapshot hash, so it is tied to the catalog by its digest pairs: an entry that matches no listing, a file with another schema, or a file whose stated counts differ from counts recomputed from its entries is refused, and nothing is written. A partial file works: each listing it leaves out shows as not scanned. Run it on the clean snapshot, not on a copy that was already synced.
