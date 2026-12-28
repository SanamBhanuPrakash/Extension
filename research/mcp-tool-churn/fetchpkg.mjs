import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const cache = new Map();
export async function tarballUrls(name) {
  if (cache.has(name)) return cache.get(name);
  const r = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`);
  const j = await r.json();
  const t = j.time || {};
  const m = Object.entries(j.versions || {})
    .filter(([v]) => !/-(alpha|beta|rc|next|canary|dev)/i.test(v))
    .map(([v, meta]) => ({ v, at: (t[v] || '').slice(0, 10), url: meta.dist?.tarball }))
    .filter((x) => x.url)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  cache.set(name, m); return m;
}
/* Each tarball lands in its own new empty directory and is only ever read.
   Nothing from it is executed, and no interpreter is started inside it. */
export async function fetchInto(url, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error('http' + res.status);
  writeFileSync(`${dir}/p.tgz`, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xzf', `${dir}/p.tgz`, '-C', dir], { timeout: 120000, stdio: 'ignore' });
  return dir;
}
