/*
 * Classify what changed between consecutive published versions.
 *
 * Three traps, handled explicitly rather than averaged away:
 *
 * 1. A version that failed to answer is NOT an unchanged version. Comparing
 *    across the gap is still the right thing — a user upgrading skips it too
 *    — but the transition is marked as spanning a gap, because a change
 *    inside the gap cannot be attributed to one release.
 * 2. A version answering with zero tools is almost always an auth-gated list,
 *    not a server that deleted every tool. Counting those as removals would
 *    manufacture churn. They are excluded and reported separately.
 * 3. Adding a tool is not the same event as rewording an existing one. The
 *    first is a new capability a person would be asked about anyway; the
 *    second is the shape of a rug pull. They are never summed.
 */
import { readFileSync, readdirSync } from 'node:fs';

const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
const words = (s) => norm(s).split(' ').filter(Boolean);

function wordDiff(a, b) {
  const A = new Set(words(a)), B = new Set(words(b));
  let add = 0, del = 0;
  for (const w of B) if (!A.has(w)) add++;
  for (const w of A) if (!B.has(w)) del++;
  return { add, del, before: words(a).length, after: words(b).length };
}

const rows = [], descChanges = [];
let emptyAnswers = 0;

for (const f of readdirSync('out').filter((x) => x.endsWith('.json'))) {
  const vs = JSON.parse(readFileSync(`out/${f}`, 'utf8'));
  const name = f.replace(/\.json$/, '').replace(/^_/, '@').replace(/_/g, '/');
  const answered = vs.filter((v) => v.ok);
  const usable = answered.filter((v) => (v.tools || []).length > 0);
  emptyAnswers += answered.length - usable.length;

  const r = { name, published: vs.length, answered: answered.length, usable: usable.length,
    first: usable[0]?.at, last: usable.at(-1)?.at,
    steps: 0, gapSteps: 0,
    added: 0, removed: 0, descChanged: 0, schemaChanged: 0, annChanged: 0,
    releasesWithAnyChange: 0, releasesWithExistingToolChange: 0 };

  for (let i = 1; i < usable.length; i++) {
    const prev = usable[i - 1], cur = usable[i];
    const prevIdx = vs.indexOf(prev), curIdx = vs.indexOf(cur);
    const spansGap = curIdx - prevIdx > 1;
    r.steps++; if (spansGap) r.gapSteps++;

    const P = new Map(prev.tools.map((t) => [t.name, t]));
    const C = new Map(cur.tools.map((t) => [t.name, t]));
    let added = 0, removed = 0, desc = 0, schema = 0, ann = 0;
    for (const n of C.keys()) if (!P.has(n)) added++;
    for (const n of P.keys()) if (!C.has(n)) removed++;
    for (const [n, c] of C) {
      const p = P.get(n); if (!p) continue;
      if (norm(p.description) !== norm(c.description)) {
        desc++;
        descChanges.push({ server: name, tool: n, from: prev.v, to: cur.v, at: cur.at,
          spansGap, ...wordDiff(p.description, c.description),
          beforeText: norm(p.description), afterText: norm(c.description) });
      }
      if (p.schema !== c.schema) schema++;
      if (p.annotations !== c.annotations) ann++;
    }
    r.added += added; r.removed += removed; r.descChanged += desc;
    r.schemaChanged += schema; r.annChanged += ann;
    if (added || removed || desc || schema || ann) r.releasesWithAnyChange++;
    if (desc || schema || ann) r.releasesWithExistingToolChange++;
  }
  rows.push(r);
}

rows.sort((a, b) => b.published - a.published);
const T = (k) => rows.reduce((n, r) => n + r[k], 0);
const months = (r) => r.first && r.last
  ? Math.max(1, (new Date(r.last) - new Date(r.first)) / 2.63e9) : 1;

console.log('server                                    pub  ans  steps  +tool  -tool  desc  schema  anyChg  existChg');
for (const r of rows) {
  console.log(
    r.name.padEnd(42).slice(0, 42),
    String(r.published).padStart(3), String(r.answered).padStart(4), String(r.steps).padStart(6),
    String(r.added).padStart(6), String(r.removed).padStart(6), String(r.descChanged).padStart(5),
    String(r.schemaChanged).padStart(7), String(r.releasesWithAnyChange).padStart(7),
    String(r.releasesWithExistingToolChange).padStart(9));
}
const steps = T('steps');
console.log('\n--- totals ---');
console.log('servers', rows.length, '| versions published', T('published'), '| answered', T('answered'),
  `(${(100 * T('answered') / T('published')).toFixed(1)}%)`);
console.log('empty-list answers excluded (auth-gated):', emptyAnswers);
console.log('version-to-version steps compared:', steps, '| of which span an unanswered gap:', T('gapSteps'));
console.log('');
console.log('steps with ANY change:                ', T('releasesWithAnyChange'),
  `(${(100 * T('releasesWithAnyChange') / steps).toFixed(1)}% of upgrades)`);
console.log('steps changing an EXISTING tool:      ', T('releasesWithExistingToolChange'),
  `(${(100 * T('releasesWithExistingToolChange') / steps).toFixed(1)}% of upgrades)`);
console.log('  of those, description rewrites:     ', T('descChanged'), 'tool-level events');
console.log('  schema-only changes:                ', T('schemaChanged'));
console.log('tools added over the period:          ', T('added'));
console.log('tools removed:                        ', T('removed'));

const perYear = rows.map((r) => ({ n: r.name,
  rate: r.releasesWithExistingToolChange / months(r) * 12 })).sort((a, b) => b.rate - a.rate);
console.log('\n--- prompts per year, if the ledger asks only about existing tools ---');
for (const p of perYear.slice(0, 8)) console.log(' ', p.rate.toFixed(1).padStart(5), p.n);
const med = perYear.map(p => p.rate).sort((a, b) => a - b)[Math.floor(perYear.length / 2)];
console.log('  median across all servers:', med.toFixed(1), 'per server per year');

console.log('\n--- size of description rewrites (words added/removed) ---');
const buckets = { 'trivial (<=3 words)': 0, 'small (4-15)': 0, 'substantial (16-60)': 0, 'rewrite (>60)': 0 };
for (const d of descChanges) {
  const m = d.add + d.del;
  if (m <= 3) buckets['trivial (<=3 words)']++;
  else if (m <= 15) buckets['small (4-15)']++;
  else if (m <= 60) buckets['substantial (16-60)']++;
  else buckets['rewrite (>60)']++;
}
for (const [k, v] of Object.entries(buckets))
  console.log('  ', String(v).padStart(4), k, `(${(100 * v / Math.max(1, descChanges.length)).toFixed(0)}%)`);
import { writeFileSync } from 'node:fs';
writeFileSync('desc-changes.json', JSON.stringify(descChanges, null, 1));
console.log('\n', descChanges.length, 'description changes written to desc-changes.json');
