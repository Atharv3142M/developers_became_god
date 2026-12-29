import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { main } from '../src/cli.ts';
import { FixtureProvider, textBytes, type FixtureCommitInput } from '../src/providers/fixture.ts';
import { recognizeLicense } from '../src/scanner/license-text.ts';
import { collectLicenseEvidence } from '../src/scanner/license.ts';
import type { ScanLimits } from '../src/scanner/types.ts';

const APACHE = await readFile(new URL('./fixtures/licenses/Apache-2.0.txt', import.meta.url), 'utf8');
const MIT = `MIT License

Copyright (c) 2026 Example Author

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
`;
const skill = (name: string, license?: string) => `---\nname: ${name}\ndescription: A test skill.\n${license === undefined ? '' : `license: ${license}\n`}---\n# ${name}\n`;

async function evidence(files: Record<string, string>, extra: Partial<FixtureCommitInput> = {}, limits: Partial<ScanLimits> = {}) {
  const provider = new FixtureProvider({ id: 7, fullName: 'fixture/licensed' });
  provider.setBranch('main', provider.addCommit({
    files: new Map(Object.entries(files).map(([path, text]) => [path, textBytes(text)])),
    committedAt: '2026-12-01T00:00:00Z',
    ...extra,
  }));
  const report = await collectLicenseEvidence({ provider, repository: 'fixture/licensed', ref: 'main', limits });
  return { provider, report, skill: (name: string) => report.skills.find((item) => item.name === name)! };
}

test('only unmodified license texts are recognized', () => {
  assert.equal(recognizeLicense(MIT), 'MIT');
  assert.equal(recognizeLicense(MIT.replaceAll('\n', '\r\n').replace('MIT License', '# The MIT License (MIT)')), 'MIT');
  assert.equal(recognizeLicense(APACHE), 'Apache-2.0');
  assert.equal(recognizeLicense(APACHE.replace('[yyyy] [name of copyright owner]', '2026 Example Author')), 'Apache-2.0');
  assert.equal(recognizeLicense(APACHE.slice(0, APACHE.indexOf('APPENDIX:'))), 'Apache-2.0');

  const changed: Record<string, string> = {
    'a condition after the text': `${MIT}\nThe Software may not be sold.\n`,
    'a condition before the text': `Commons Clause applies.\n${MIT}`,
    'a condition in the copyright line': MIT.replace('Example Author', 'Example Author. Non-commercial use only'),
    'a changed word': MIT.replace('without restriction', 'with restriction'),
    'a missing warranty paragraph': MIT.slice(0, MIT.indexOf('THE SOFTWARE IS')),
    'a condition after the Apache terms': APACHE.replace('APPENDIX:', 'Commercial use is prohibited.\n\nAPPENDIX:'),
    'a condition in the Apache notice': APACHE.replace('[yyyy] [name of copyright owner]', '2026 Example. Commercial use prohibited.'),
    'an empty file': '',
  };
  for (const [what, text] of Object.entries(changed)) assert.equal(recognizeLicense(text), null, what);
});

test('each skill gets its own evidence and status', async () => {
  const { report, skill: get } = await evidence({
    LICENSE: MIT,
    NOTICE: 'Example notice.',
    'skills/plain/SKILL.md': skill('plain'),
    'skills/agrees/SKILL.md': skill('agrees', 'mit'),
    'skills/differs/SKILL.md': skill('differs', '"Apache-2.0"'),
    'skills/own-file/SKILL.md': skill('own-file'),
    'skills/own-file/LICENSE.txt': APACHE,
    'skills/custom/SKILL.md': skill('custom', 'Proprietary. LICENSE.txt has complete terms'),
    'skills/custom/LICENSE.txt': 'All use needs written approval.',
  });
  assert.equal(report.schemaVersion, 'dbg.license/v1');
  assert.equal(report.coverage.state, 'complete');
  assert.deepEqual(
    Object.fromEntries(report.skills.map((item) => [item.name, [item.status, item.licenses]])),
    {
      agrees: ['consistent', ['MIT']],
      custom: ['unrecognized', ['MIT']],
      differs: ['multiple', ['Apache-2.0', 'MIT']],
      'own-file': ['multiple', ['Apache-2.0', 'MIT']],
      plain: ['consistent', ['MIT']],
    },
  );
  assert.deepEqual(get('plain').files, ['LICENSE', 'NOTICE']);
  assert.deepEqual(get('own-file').files, ['LICENSE', 'NOTICE', 'skills/own-file/LICENSE.txt'], 'another skill\'s file is not listed');
  assert.deepEqual(get('differs').declarations, [{ path: 'skills/differs/SKILL.md', line: 4, value: 'Apache-2.0', spdx: 'Apache-2.0' }]);
  assert.equal(report.files.find((file) => file.path === 'NOTICE')?.spdx, null);
});

test('declarations alone, plugin manifests and missing evidence stay distinct', async () => {
  const bare = await evidence({ 'skills/a/SKILL.md': skill('a'), 'skills/b/SKILL.md': skill('b', 'MIT') });
  assert.equal(bare.skill('a').status, 'none-found');
  assert.equal(bare.skill('b').status, 'declared-only');

  const manifest = await evidence({
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'pack', license: 'Apache-2.0' }),
    'skills/a/SKILL.md': skill('a'),
  });
  assert.equal(manifest.skill('a').status, 'declared-only');
  assert.deepEqual(manifest.skill('a').declarations, [{ path: '.claude-plugin/plugin.json', line: null, value: 'Apache-2.0', spdx: 'Apache-2.0' }]);

  const list = await evidence({ LICENSE: MIT, 'skills/a/SKILL.md': '---\nname: a\nlicense:\n  - Custom\n---\n' });
  assert.equal(list.skill('a').status, 'unrecognized', 'a value the reader cannot parse is not ignored');
});

test('license files of linked shared files and license folders count', async () => {
  const { skill: get } = await evidence({
    'skills/a/SKILL.md': `${skill('a')}\nSee [the guide](../../shared/guide.md).\n`,
    'skills/b/SKILL.md': skill('b'),
    'shared/guide.md': '# Guide\n',
    'shared/LICENSE': APACHE,
    'LICENSES/MIT.txt': MIT,
  });
  assert.deepEqual(get('a').licenses, ['Apache-2.0', 'MIT']);
  assert.deepEqual(get('b').licenses, ['MIT']);
});

test('evidence that could not be read is incomplete, never absent', async () => {
  const files = { LICENSE: MIT, 'skills/a/SKILL.md': skill('a', 'MIT') };
  // The fixture drops the second half of a truncated tree, which is all of zz/.
  const padding = Object.fromEntries(['1', '2', '3', '4', '5'].map((name) => [`zz/${name}.txt`, name]));
  const truncated = await evidence({ 'skills/a/SKILL.md': skill('a'), ...padding }, { truncated: true });
  assert.equal(truncated.skill('a').status, 'incomplete');
  assert.equal(truncated.report.coverage.state, 'partial');

  const linked = await evidence({ 'skills/a/SKILL.md': skill('a', 'MIT') }, {
    extraEntries: [{ path: 'LICENSE', mode: '120000', type: 'blob', sha: 'a'.repeat(40), size: 9 }],
  });
  assert.equal(linked.skill('a').status, 'incomplete');
  assert.equal(linked.report.files[0].unread, 'symbolic link is not followed');

  const large = await evidence({ ...files, LICENSE: `${MIT}${' '.repeat(4000)}` }, {}, { maxFileBytes: 2000 });
  assert.equal(large.skill('a').status, 'incomplete');
});

test('tampered license bytes are not used', async () => {
  const provider = new FixtureProvider({ id: 7, fullName: 'fixture/licensed' });
  provider.setBranch('main', provider.addCommit({ files: new Map([['LICENSE', textBytes(MIT)], ['skills/a/SKILL.md', textBytes(skill('a'))]]), committedAt: '2026-12-01T00:00:00Z' }));
  provider.tamper.set('LICENSE', textBytes(APACHE));
  const report = await collectLicenseEvidence({ provider, repository: 'fixture/licensed', ref: 'main' });
  assert.equal(report.skills[0].status, 'incomplete');
  assert.deepEqual(report.skills[0].licenses, []);
});

test('the license command prints the same report twice and reads each file once', async () => {
  const { provider, report } = await evidence({ LICENSE: MIT, 'skills/a/SKILL.md': skill('a') });
  assert.equal(new Set(provider.reads).size, provider.reads.length);
  const output: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string) => (output.push(chunk), true)) as typeof process.stdout.write;
  try {
    assert.equal(await main(['license', 'fixture/licensed', '--ref', 'main'], provider), 0);
    assert.equal(await main(['license', 'fixture/licensed', '--ref', 'main'], provider), 0);
  } finally {
    process.stdout.write = write;
  }
  assert.equal(output[0], output[1]);
  assert.deepEqual(JSON.parse(output[0]), report);
});
