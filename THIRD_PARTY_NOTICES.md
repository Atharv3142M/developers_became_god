# Third-party notices

Developers Became God is licensed under the [Apache License 2.0](LICENSE). The files below hold short pieces of other projects' work, which keep their own licenses.

The demo catalog in `demo/seed/` records what the scanner found in two public repositories: file names, hashes, each skill's own description, links, and single lines of at most 160 characters that mention another skill. It holds no complete skill file. `recipes/superpowers-7.1.0.recipe.json` and `eval/retrieval/tasks.json` name skills of the same repositories in our own words.

## Superpowers

- Source: https://github.com/obra/superpowers
- Versions: v7.0.2 (`22f0b463e7a5e579904dd6211a520321035526f7`) and v7.1.0 (`522986dabe61efd8bee711a6ffe30df679cf6195`)
- Used in: `demo/seed/superpowers-*.json`

```text
MIT License

Copyright (c) 2025 Jesse Vincent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Agent Skills

- Source: https://github.com/addyosmani/agent-skills
- Version: 0.6.19 (`57d90c8b288b6d87787e6451f24af6e095ef4488`)
- Used in: `demo/seed/agent-skills-0.6.19.scan.json`

```text
MIT License

Copyright (c) 2025 Addy Osmani

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Curated catalog

The curated catalog (`catalog/`) quotes names and descriptions from the repositories listed in [`catalog/sources.json`](catalog/sources.json). The license texts that go with them are in [`catalog/NOTICES.md`](catalog/NOTICES.md), not repeated here, because that file is generated from the pinned commits and would otherwise be copied by hand. Read it with every copy of `catalog.json`.
