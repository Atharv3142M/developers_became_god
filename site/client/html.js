// The only way markup is made, in the build and in the browser. Every value is
// escaped unless it is itself markup from this helper. There is no way to pass
// in raw text from a snapshot as markup.

// Invisible characters could reorder or hide text, so they are written out.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

export class Markup {
  #text;
  constructor(text) {
    this.#text = text;
  }
  toString() {
    return this.#text;
  }
}

export function plain(value) {
  return String(value).replace(HIDDEN, (char) => (char === '\n' || char === '\t' ? char : `\\u{${char.codePointAt(0).toString(16)}}`));
}

export function escape(value) {
  return plain(value).replace(/[&<>"'`]/g, (char) => ENTITIES[char]);
}

function render(value) {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (value instanceof Markup) return value.toString();
  if (Array.isArray(value)) return value.map(render).join('');
  return escape(value);
}

/** Put values only between tags or inside quoted attributes. */
export function html(strings, ...values) {
  let text = strings[0];
  for (let i = 0; i < values.length; i += 1) text += render(values[i]) + strings[i + 1];
  return new Markup(text);
}

/** A link target on GitHub, or null. Nothing else from a snapshot becomes a link. */
export function githubUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://github.com/')) return null;
  try {
    const url = new URL(value);
    return url.origin === 'https://github.com' && url.username === '' && url.password === '' ? url.href : null;
  } catch {
    return null;
  }
}

/** A path inside the site, with each part of a slug encoded. */
export function sitePath(base, section, slug = '') {
  const path = slug.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `${base}${section}/${path === '' ? '' : `${path}/`}`;
}
