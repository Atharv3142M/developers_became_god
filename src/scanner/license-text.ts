// Recognizes unmodified license texts. A text matches only when all of its
// words match a known license. Anything added or changed makes it unrecognized,
// so an extra condition is never reported as a plain license.

import { sha256Hex } from './hash.ts';

/** SPDX ids by SHA-256 of the normalized text, without title and copyright lines. From spdx-license-list 6.12.0. */
const TEXTS: Record<string, string> = {
  '25a274d52b3014d9bd64e0f3362fd279ac1655f163d5c518f6b9f6c43354802c': '0BSD',
  '95ebafaabf80c10ce0c02d6506b3c942348da0561e2d2af910f930ef055bc343': 'Apache-2.0',
  '986c3c3199a93b916c8f2e0aeed57819bcbdcb2cd9d99902dcc9d74b53f93a74': 'BSD-2-Clause',
  '53075742228962c7ea381b8242c64602fa32e7b8f52facb6d13ee4f9c596ddfa': 'BSD-3-Clause',
  '8a20adffc7304b14c6abf18e4f5b5dd165c30fe18458e37e657014e4a1e7241a': 'CC0-1.0',
  '7bed11ada181e6a63598e2da423080dd990b5647feaf0f67008662a131aec2c7': 'ISC',
  '0cf21bdfd1964a97a8615e128534845826afbc887edc95aa5c925cbf64386b5c': 'MIT',
  'a181c333030f65ebcf2eabeca3493225b6b03fce6907bdd3e59e7a8a37180fbd': 'MIT-0',
  'd2954ecddd82787482d526252c2595f628a7e2ccd8c32b969382705b61c7ed8d': 'MPL-2.0',
  '7a4d92cdb11d254973a073803be1148a5402f1b2ca67808cdb3ef78b596102cd': 'Unlicense',
  '217da0747cec63a2e734185db11cbaa819bcd9e5b83cd12f812128fffe66e26a': 'ISC', // "the author" in place of "ISC"
};

/** Standard notice printed after the terms of the Apache License. Optional in a LICENSE file. */
const APACHE_APPENDIX = /^(.* end of terms and conditions)( appendix .* within third party archives) (copyright .{1,300}?) (licensed under the apache license version 2 0 the license .*)$/;
const APACHE_APPENDIX_HASH = '91de885a95c79c08268ac99e478c95499f3226dde197082b30b5403f09c7b9d0';

const TITLE = /^(the )?(mit license|mit no attribution|isc license|bsd zero clause license|zero clause bsd( license)?|(bsd )?[23] clause bsd license|bsd [23] clause (new or revised |simplified )?license|new bsd license|simplified bsd license|mit license mit|license)$/;
const COPYRIGHT = /^(copyright|\(c\)|©|all rights reserved)/i;
/** `1.`, `(a)` or `*` at the start of a line. Projects number the same text differently. */
const LIST_MARKER = /^\s*(\(?[0-9a-z]{1,2}[.)]|[*+-])\s+/i;
/** Words that would turn a copyright line into a term. */
const TERMS = /\b(licen[cs]\w*|permi\w*|commercial\w*|restrict\w*|prohibit\w*|not|only|must|except\w*|without|use\w*|condition\w*)\b/i;

const words = (text: string): string => text.normalize('NFKC').toLowerCase().replaceAll('https:', 'http:').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function licenseBody(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  let start = 0;
  while (start < lines.length) {
    const line = lines[start].trim().replace(/^[#*\s]+/, '');
    const plain = words(line);
    const holder = COPYRIGHT.test(line) && line.length <= 200 && !TERMS.test(line);
    if (plain !== '' && !holder && !TITLE.test(plain)) break;
    start += 1;
  }
  return words(lines.slice(start).map((line) => line.replace(LIST_MARKER, '')).join('\n'));
}

/** The SPDX id of an unmodified, known license text, or null. */
export function recognizeLicense(text: string): string | null {
  let body = licenseBody(text);
  const appendix = APACHE_APPENDIX.exec(body);
  if (appendix && !TERMS.test(appendix[3]) && sha256Hex(`${appendix[2]} ${appendix[4]}`) === APACHE_APPENDIX_HASH) body = appendix[1];
  const hash = sha256Hex(body);
  return TEXTS[hash] ?? null;
}
