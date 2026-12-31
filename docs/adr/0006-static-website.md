# 0006: A static website without a framework

Status: accepted, 2026-12-31

## Context

The public catalog needs a website that is fast, cheap to host and safe with text that anyone on GitHub can write. The catalog has tens of skills today and may have thousands later. This repository has no runtime dependencies.

## Decision

- `scripts/build-site.ts` turns one `dbg.catalog/v1` snapshot into plain files. Every skill, pack, source and topic gets its own page, so they work without JavaScript and in search engines.
- No framework, bundler or CSS tool. Pages are TypeScript functions that Node.js runs directly. The browser scripts are plain modules.
- One `html` helper makes all markup, in the build and in the browser. It escapes every value. Links from a snapshot may lead only to `https://github.com/`.
- Search runs in the browser on a compact index, split into files of 2,000 skills.
- The website lives on the branch `Website`, apart from `main`. The owner asked for that. `main` is merged into `Website`, never the other way round.

## Alternatives

- **Astro or Next.js** bring routing and tooling, and hundreds of packages to watch. The site has a dozen page layouts and needs neither.
- **Rendering on a server** needs a host that runs code and a plan for its limits. The data changes only when a snapshot does.
- **A search service** costs money and learns what people look for.

## Consequences

- With 42 skills a first visit loads about 60 KB, compressed: scripts 13, styles 5, fonts 40 and the index 4.
- Above roughly 20,000 skills the index gets too large to download at once. Search then has to move to the read API.
- A change to the shared helper changes every page, so the tests check all pages for links, headings and escaping.
- GitHub Pages can't send response headers, so the content security policy is a `meta` element. It can't forbid other sites from showing the pages in a frame. A host with headers should add `frame-ancestors 'none'`.

To go back, delete `site/`, `scripts/build-site.ts` and the workflow. Nothing else uses them.
