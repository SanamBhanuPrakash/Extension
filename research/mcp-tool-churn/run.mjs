/*
 * Measure tool-description churn by running every published version of a
 * server and asking it for its own tool list.
 *
 * Ground truth, not parsing: whatever the server answers to tools/list is
 * exactly what a client would pin. No language-specific extractor to be
 * wrong, and no judgement about what counts as a tool definition.
 *
 * Servers that need a key are given an obviously fake one. Many list their
 * tools before authenticating anything; the ones that do not are recorded as
 * failures rather than as "no change", because an unmeasured version is not
 * an unchanged version.
 */
import { askTools } from './probe.mjs';
import { writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FAKE = 'not-a-real-key-0000';
const EXTRA = {
  '@modelcontextprotocol/server-filesystem': { args: ['/tmp/claude-0/churn/fsroot'] },
  'firecrawl-mcp': { env: { FIRECRAWL_API_KEY: FAKE } },
  'exa-mcp-server': { env: { EXA_API_KEY: FAKE } },
  'tavily-mcp': { env: { TAVILY_API_KEY: FAKE } },
  'figma-developer-mcp': { env: { FIGMA_API_KEY: FAKE }, args: [`--figma-api-key=${FAKE}`, '--stdio'] },
  '@notionhq/notion-mcp-server': { env: { NOTION_TOKEN: FAKE, OPENAPI_MCP_HEADERS: '{}' } },
  '@sentry/mcp-server': { env: { SENTRY_ACCESS_TOKEN: FAKE, SENTRY_HOST: 'sentry.io' }, args: [`--access-token=${FAKE}`] },
  '@supabase/mcp-server-supabase': { env: { SUPABASE_ACCESS_TOKEN: FAKE }, args: [`--access-token=${FAKE}`] },
  'mongodb-mcp-server': { env: { MDB_MCP_CONNECTION_STRING: 'mongodb://localhost:27017/x' } },
  'airtable-mcp-server': { env: { AIRTABLE_API_KEY: FAKE }, args: [FAKE] },
  '@21st-dev/magic': { env: { API_KEY: FAKE }, args: [`API_KEY=${FAKE}`] },
  '@upstash/context7-mcp': { env: { UPSTASH_REDIS_REST_URL: 'http://x', UPSTASH_REDIS_REST_TOKEN: FAKE } },
  'mcp-remote': { args: ['http://127.0.0.1:9/sse'] },
};

const PKGS = JSON.parse(readFileSync('pkgs.json', 'utf8'));
const LIMIT = Number(process.env.CONC || 6);

async function versionsOf(name) {
  const r = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`);
  const j = await r.json();
  const t = j.time || {};
  return Object.keys(j.versions || {})
    .filter((v) => !/-(alpha|beta|rc|next|canary|dev)/i.test(v))
    .map((v) => ({ v, at: (t[v] || '').slice(0, 10) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

for (const name of PKGS) {
  const file = `out/${name.replace(/[@/]/g, '_')}.json`;
  if (existsSync(file)) { console.log('skip (done)', name); continue; }
  const vs = await versionsOf(name);
  const extra = EXTRA[name] || {};
  const results = [];
  let i = 0;
  const worker = async () => {
    while (i < vs.length) {
      const { v, at } = vs[i++];
      const r = await askTools('npx', ['-y', `${name}@${v}`, ...(extra.args || [])],
        { env: extra.env || {}, timeoutMs: 75000 });
      results.push({ v, at, ok: r.ok,
        why: r.ok ? undefined : r.why,
        tools: r.ok ? r.tools.map((t) => ({
          name: t.name,
          description: t.description ?? null,
          schema: JSON.stringify(t.inputSchema ?? null),
          annotations: JSON.stringify(t.annotations ?? null),
        })) : undefined });
    }
  };
  await Promise.all(Array.from({ length: LIMIT }, worker));
  results.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : vs.findIndex(x => x.v === a.v) - vs.findIndex(x => x.v === b.v)));
  writeFileSync(file, JSON.stringify(results, null, 1));
  const ok = results.filter((r) => r.ok).length;
  console.log(`${name}: ${ok}/${results.length} versions answered`);
  /*
   * Clear the download cache between packages.
   *
   * Every version of every server is a fresh install, and the cache keeps
   * all of them. Seventy versions of a server that bundles a browser driver
   * is gigabytes, and the first attempt at this run filled the volume and
   * died at the tenth package with its results half written. Bounded now:
   * the cache only ever holds one package's versions.
   */
  for (const d of ['/root/.npm/_cacache', '/root/.npm/_npx']) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
console.log('ALL DONE');
