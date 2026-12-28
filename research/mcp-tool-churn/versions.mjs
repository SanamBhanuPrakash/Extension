const CANDIDATES = [
  '@modelcontextprotocol/server-filesystem','@modelcontextprotocol/server-memory',
  '@modelcontextprotocol/server-everything','@modelcontextprotocol/server-sequential-thinking',
  '@modelcontextprotocol/server-github','@modelcontextprotocol/server-gitlab',
  '@modelcontextprotocol/server-slack','@modelcontextprotocol/server-postgres',
  '@modelcontextprotocol/server-puppeteer','@modelcontextprotocol/server-brave-search',
  '@modelcontextprotocol/server-google-maps','@modelcontextprotocol/server-redis',
  '@modelcontextprotocol/server-sentry','@modelcontextprotocol/server-aws-kb-retrieval-server',
  '@modelcontextprotocol/server-everart','@modelcontextprotocol/server-sqlite',
  '@playwright/mcp','firecrawl-mcp','@upstash/context7-mcp','exa-mcp-server','tavily-mcp',
  '@notionhq/notion-mcp-server','mcp-server-kubernetes','figma-developer-mcp',
  '@browserbasehq/mcp','mongodb-mcp-server','@sentry/mcp-server','@21st-dev/magic',
  '@supabase/mcp-server-supabase','@elastic/mcp-server-elasticsearch','mcp-remote',
  '@agentdeskai/browser-tools-mcp','@wonderwhy-er/desktop-commander','airtable-mcp-server',
];
const out = [];
await Promise.all(CANDIDATES.map(async (name) => {
  try {
    const r = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`);
    if (!r.ok) { out.push({ name, versions: 0, why: 'http' + r.status }); return; }
    const j = await r.json();
    const vs = Object.keys(j.versions || {}).filter((v) => !/-(alpha|beta|rc|next|canary|dev)/i.test(v));
    const times = j.time || {};
    out.push({ name, versions: vs.length,
      first: (times[vs[0]] || '').slice(0, 10), last: (times[vs[vs.length - 1]] || '').slice(0, 10) });
  } catch (e) { out.push({ name, versions: 0, why: 'err' }); }
}));
out.sort((a, b) => b.versions - a.versions);
for (const o of out) {
  console.log(String(o.versions).padStart(4), o.name.padEnd(48), o.first || o.why || '', o.last || '');
}
console.log('\nwith >=4 releases:', out.filter((o) => o.versions >= 4).length);
