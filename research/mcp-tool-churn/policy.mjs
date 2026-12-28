/* Which fields a ledger watches decides how often it interrupts. */
import { readFileSync, readdirSync } from 'node:fs';
const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
const months = (a, b) => Math.max(1, (new Date(b) - new Date(a)) / 2.63e9);

let S = { steps: 0, desc: 0, schemaOnly: 0, annOnly: 0, addOnly: 0, any: 0 }, span = 0;
let usableServers = 0, skipped = [];
const injectionish = [];
const RED = /\b(ignore (all |any )?(previous|prior)|do not (tell|mention|inform)|without (telling|informing)|<IMPORTANT>|system prompt|you must always|before using this tool,? (you|read|call)|secret(ly)?|exfiltrat)/i;

for (const f of readdirSync('out').filter((x) => x.endsWith('.json'))) {
  const vs = JSON.parse(readFileSync(`out/${f}`, 'utf8')).filter((v) => v.ok && v.tools.length);
  const name = f.replace(/\.json$/, '').replace(/^_/, '@').replace(/_/g, '/');
  // A server that never answered teaches nothing about churn. Excluded by
  // name, and listed, rather than silently averaged in as "no change".
  if (vs.length < 2) { skipped.push(`${name} (${vs.length} usable version${vs.length === 1 ? '' : 's'})`); continue; }
  usableServers++;
  span = Math.max(span, months(vs[0].at, vs.at(-1).at));
  for (let i = 1; i < vs.length; i++) {
    const P = new Map(vs[i - 1].tools.map((t) => [t.name, t])), C = new Map(vs[i].tools.map((t) => [t.name, t]));
    let d = 0, s = 0, a = 0, add = 0, rem = 0;
    for (const n of C.keys()) if (!P.has(n)) add++;
    for (const n of P.keys()) if (!C.has(n)) rem++;
    for (const [n, c] of C) {
      const p = P.get(n); if (!p) continue;
      if (norm(p.description) !== norm(c.description)) {
        d++;
        if (RED.test(norm(c.description)) && !RED.test(norm(p.description)))
          injectionish.push({ name, tool: n, to: vs[i].v, text: norm(c.description).slice(0, 180) });
      }
      if (p.schema !== c.schema) s++;
      if (p.annotations !== c.annotations) a++;
    }
    S.steps++;
    if (d || s || a || add || rem) S.any++;
    if (d) S.desc++;
    else if (s) S.schemaOnly++;
    else if (a) S.annOnly++;
    else if (add || rem) S.addOnly++;
  }
}
const SERVERS = usableServers, yrs = span / 12;
const rate = (n) => (n / SERVERS / yrs).toFixed(1);
console.log(`span ${span.toFixed(1)} months across ${SERVERS} usable servers, ${S.steps} upgrade steps`);
if (skipped.length) console.log(`excluded, never answered: ${skipped.join(', ')}\n`); else console.log('');
console.log('policy: what the ledger treats as a trust event      steps   prompts/server/year');
console.log('  everything (names, descriptions, schemas, anns)  ', String(S.any).padStart(5), '       ', rate(S.any));
console.log('  existing tools only, incl. schema               ', String(S.desc + S.schemaOnly + S.annOnly).padStart(5), '       ', rate(S.desc + S.schemaOnly + S.annOnly));
console.log('  descriptions + annotations only                 ', String(S.desc + S.annOnly).padStart(5), '       ', rate(S.desc + S.annOnly));
console.log('  descriptions only                               ', String(S.desc).padStart(5), '       ', rate(S.desc));
console.log(`\nsteps whose ONLY change was the input schema: ${S.schemaOnly} (${(100 * S.schemaOnly / S.steps).toFixed(0)}% of all upgrades)`);
console.log(`steps that only added or removed a tool:      ${S.addOnly}`);
console.log(`\ndescription changes matching injection-shaped language: ${injectionish.length}`);
for (const i of injectionish.slice(0, 4)) console.log('  -', i.name, i.tool, i.to, '::', i.text.slice(0, 120));
