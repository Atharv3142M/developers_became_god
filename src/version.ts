// The product version, from package.json. `--version` and the MCP server report it.
// It is not SCANNER_VERSION (src/scanner/types.ts), which is the scanner's own version
// and changes only when the scan output changes.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PACKAGE_VERSION = (
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }
).version;
