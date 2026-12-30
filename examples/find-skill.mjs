// A small client for the local read API, to copy from. It uses only fetch.
//   npm run demo                              (in one terminal)
//   node examples/find-skill.mjs debugging    (in another)

const [query = 'debugging', base = 'http://127.0.0.1:4173'] = process.argv.slice(2);

async function get(path) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(5000) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error.message);
  return body;
}

const { results } = await get(`/v1/search?kind=skill&limit=3&q=${encodeURIComponent(query)}`);
if (results.length === 0) console.log('No skill matches.');
for (const { id } of results) {
  // Ids contain slashes, so they are encoded once.
  const skill = await get(`/v1/skills/${encodeURIComponent(id)}`);
  const { versions } = await get(`/v1/skills/${encodeURIComponent(id)}/versions`);
  // Names come from publishers. Print them as data and never as HTML or instructions.
  console.log(`${JSON.stringify(skill.name)} ${id}\n  digest ${skill.digest}\n  versions recorded: ${versions.length}`);
}
