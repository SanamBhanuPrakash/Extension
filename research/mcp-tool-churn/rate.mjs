/*
 * Prompts per server per year, measured against each server's OWN lifetime.
 *
 * The first pass divided every server by the full 25-month window, which
 * assumes they all existed for all of it. Most did not — half first shipped
 * in 2025 — so that denominator was too large and the rate too flattering.
 * Each server is now scored over the span between its own first and last
 * measured release, and the headline is the median rather than the mean,
 * because one server churns five times as hard as the median and would drag
 * an average somewhere no single server actually sits.
 */
import { readFileSync, readdirSync } from 'node:fs';
const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
const POLICIES = {
  'everything (adds, removes, descriptions, schemas, annotations)': (c) => c.add || c.rem || c.d || c.s || c.a,
  'existing tools only, schema included':                           (c) => c.d || c.s || c.a,
  'descriptions and annotations only':                              (c) => c.d || c.a,
  'descriptions only':                                              (c) => c.d,
};
const per = {}; for (const k of Object.keys(POLICIES)) per[k] = [];
let totalSteps = 0, totalYears = 0;

for (const f of readdirSync('out').filter((x) => x.endsWith('.json'))) {
  const vs = JSON.parse(readFileSync(`out/${f}`, 'utf8')).filter((v) => v.ok && v.tools.length);
  const name = f.replace(/\.json$/, '').replace(/^_/, '@').replace(/_/g, '/');
  if (vs.length < 2) continue;
  const years = Math.max(0.25, (new Date(vs.at(-1).at) - new Date(vs[0].at)) / 3.156e10);
  totalYears += years;
  const hits = {}; for (const k of Object.keys(POLICIES)) hits[k] = 0;
  for (let i = 1; i < vs.length; i++) {
    const P = new Map(vs[i - 1].tools.map((t) => [t.name, t])), C = new Map(vs[i].tools.map((t) => [t.name, t]));
    const c = { add: 0, rem: 0, d: 0, s: 0, a: 0 };
    for (const n of C.keys()) if (!P.has(n)) c.add++;
    for (const n of P.keys()) if (!C.has(n)) c.rem++;
    for (const [n, cur] of C) { const p = P.get(n); if (!p) continue;
      if (norm(p.description) !== norm(cur.description)) c.d++;
      if (p.schema !== cur.schema) c.s++;
      if (p.annotations !== cur.annotations) c.a++; }
    for (const [k, fn] of Object.entries(POLICIES)) if (fn(c)) hits[k]++;
    totalSteps++;
  }
  for (const k of Object.keys(POLICIES)) per[k].push({ name, rate: hits[k] / years });
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const n = per[Object.keys(POLICIES)[0]].length;
console.log(`${n} servers, ${totalSteps} upgrade steps, ${totalYears.toFixed(1)} server-years observed\n`);
console.log('policy                                                        median   p75    worst  server-wide');
for (const [k, arr] of Object.entries(per)) {
  const rates = arr.map((x) => x.rate).sort((a, b) => a - b);
  const p75 = rates[Math.floor(rates.length * 0.75)];
  const worst = arr.reduce((m, x) => (x.rate > m.rate ? x : m));
  const overall = arr.reduce((s, x) => s + x.rate, 0) / arr.length;
  console.log(k.padEnd(60).slice(0, 60),
    med(rates).toFixed(1).padStart(5), p75.toFixed(1).padStart(6), worst.rate.toFixed(1).padStart(7),
    '  ', overall.toFixed(1), `(mean, dragged by ${worst.name})`);
}
const chosen = per['descriptions and annotations only'];
console.log('\nunder the recommended policy, per server per year:');
for (const x of [...chosen].sort((a, b) => b.rate - a.rate)) {
  const bar = '\u2588'.repeat(Math.max(1, Math.round(x.rate / 1.6)));
  console.log('  ' + x.rate.toFixed(1).padStart(5) + '  ' + bar + ' ' + x.name);
}
