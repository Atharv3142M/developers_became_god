# 1. Package the plugin with Node and stored ZIP entries

**Status:** accepted, 2026-12-29

`npm run package` used Python, whose name and availability differ by platform. It failed on a Windows machine with a broken `python` on its path. Compressed output also depends on the zlib version, so two machines could build different bytes from the same commit.

`scripts/package-plugin.ts` writes the ZIP itself with uncompressed entries, a fixed date and fixed modes. Node.js is now the only tool needed, and one commit gives one archive digest on every platform. The archives hold a few kilobytes of text, so compression would save little. A plugin with large files would be a reason to revisit this.
