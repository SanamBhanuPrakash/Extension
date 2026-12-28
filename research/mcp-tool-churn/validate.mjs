import { toolsFromDir } from './extract.mjs';
import { tarballUrls, fetchInto } from './fetchpkg.mjs';
import { readFileSync, readdirSync, rmSync } from 'node:fs';

const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
let tp = 0, fp = 0, fn = 0, exactDesc = 0, bothPresent = 0, versions = 0, failed = 0;
const perPkg = [];

for (const f of readdirSync('out').filter((x) => x.endsWith('.json'))) {
  const truth = JSON.parse(readFileSync(`out/${f}`, 'utf8')).filter((v) => v.ok && v.tools.length);
  const name = f.replace(/\.json$/, '').replace(/^_/, '@').replace(/_/g, '/');
  const urls = new Map((await tarballUrls(name)).map((x) => [x.v, x.url]));
  let p = { name, v: 0, tp: 0, fp: 0, fn: 0, exact: 0, both: 0 };
  for (const ver of truth) {
    const url = urls.get(ver.v); if (!url) continue;
    const dir = `/tmp/claude-0/churn/tar/val`;
    try { await fetchInto(url, dir); } catch { failed++; continue; }
    let got; try { got = toolsFromDir(dir); } catch { failed++; continue; }
    versions++; p.v++;
    const T = new Map(ver.tools.map((t) => [t.name, norm(t.description)]));
    const G = new Map(got.map((t) => [t.name, norm(t.description)]));
    for (const [n, d] of G) {
      if (T.has(n)) { tp++; p.tp++; bothPresent++; p.both++;
        if (T.get(n) === d) { exactDesc++; p.exact++; } }
      else { fp++; p.fp++; }
    }
    for (const n of T.keys()) if (!G.has(n)) { fn++; p.fn++; }
    rmSync(dir, { recursive: true, force: true });
  }
  perPkg.push(p);
  console.log(`${name}: ${p.v} versions | tools found ${p.tp}, missed ${p.fn}, spurious ${p.fp} | descriptions exact ${p.exact}/${p.both}`);
}
const prec = tp / (tp + fp), rec = tp / (tp + fn);
console.log('\n=== extractor score against executed ground truth ===');
console.log('versions compared:', versions, '| tarballs that would not read:', failed);
console.log(`tool-name precision ${(100 * prec).toFixed(1)}%  recall ${(100 * rec).toFixed(1)}%`);
console.log(`description byte-exact on matched tools: ${(100 * exactDesc / bothPresent).toFixed(1)}% (${exactDesc}/${bothPresent})`);
