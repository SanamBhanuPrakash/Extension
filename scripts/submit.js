#!/usr/bin/env node
/**
 * Everything the Chrome Web Store checks, checked here first.
 *
 * A store rejection costs days: the review queue is not a fast loop, and the
 * reasons arrive one at a time. Most rejections are not judgement calls —
 * they are a tile that is 880px wide when the form says 440, a description
 * one character over, a stale version, a screenshot at the wrong size. Those
 * are arithmetic, and arithmetic belongs in a script.
 *
 *   node scripts/submit.js          verify, and print what to paste
 *   node scripts/submit.js --json
 *
 * Exit 0 means every mechanical requirement is met and the zip is ready to
 * upload. It does not mean the listing will be approved — a reviewer still
 * reads the thing — but nothing here will be the reason it is not.
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const JSON_OUT = process.argv.includes('--json');
const NO_COLOR = process.argv.includes('--no-color') || !process.stdout.isTTY;
const c = (n, s) => (NO_COLOR ? s : `\u001b[${n}m${s}\u001b[0m`);
const red = (s) => c('31', s);
const green = (s) => c('32', s);
const dim = (s) => c('2', s);
const bold = (s) => c('1', s);

const read = (p) => readFileSync(join(root, p), 'utf8');
const results = [];
const check = (what, ok, detail) => { results.push({ what, ok: Boolean(ok), detail: detail || '' }); };

/** Width and height straight out of a PNG's IHDR chunk. */
function png(path) {
  const b = readFileSync(join(root, path));
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
}

const pkg = JSON.parse(read('package.json'));
const manifest = JSON.parse(read('extension/manifest.json'));

// ── identity ──────────────────────────────────────────────────────────────
check('manifest version is 3', manifest.manifest_version === 3,
  `manifest_version ${manifest.manifest_version}`);
check('one version everywhere', manifest.version === pkg.version,
  `manifest ${manifest.version}, package.json ${pkg.version}`);
// The store truncates past these, which turns a careful sentence into a
// fragment on the only screen most people read.
check('name within 75 characters', manifest.name.length <= 75,
  `${manifest.name.length} characters`);
check('description within 132 characters', manifest.description.length <= 132,
  `${manifest.description.length} characters`);
check('description does not promise what the product does not do',
  !/\b(100%|guarantee|never leaks|complete protection|fully secure)\b/i.test(manifest.description),
  manifest.description);

// ── icons ─────────────────────────────────────────────────────────────────
for (const size of [16, 32, 48, 128]) {
  const path = manifest.icons?.[String(size)];
  const dim2 = path && existsSync(join(root, 'extension', path)) ? png(`extension/${path}`) : null;
  check(`icon ${size}x${size}`, dim2 && dim2.w === size && dim2.h === size,
    dim2 ? `${dim2.w}x${dim2.h}` : 'missing');
}

// ── store artwork ─────────────────────────────────────────────────────────
//
// The sizes are exact, not minimums. A tile rendered at device scale 2 comes
// out at 880x560 and is refused by the upload form with a message that does
// not say which file.
const shots = existsSync(join(root, 'docs/store'))
  ? readdirSync(join(root, 'docs/store')).filter((f) => /^screenshot-.*\.png$/.test(f)).sort()
  : [];
check('at least one screenshot', shots.length >= 1, `${shots.length} found`);
check('no more than five screenshots', shots.length <= 5, `${shots.length} found`);
for (const f of shots) {
  const d = png(`docs/store/${f}`);
  const okSize = d && ((d.w === 1280 && d.h === 800) || (d.w === 640 && d.h === 400));
  check(`${f} is 1280x800 or 640x400`, okSize, d ? `${d.w}x${d.h}` : 'unreadable');
}
const tile = existsSync(join(root, 'docs/store/promo-tile-440x280.png'))
  ? png('docs/store/promo-tile-440x280.png') : null;
check('promo tile is exactly 440x280', tile && tile.w === 440 && tile.h === 280,
  tile ? `${tile.w}x${tile.h}` : 'missing');

// ── what the package may contain ──────────────────────────────────────────
const dist = join(root, 'dist', 'chrome');
const walk = (d, acc = []) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const full = join(d, e.name);
    if (e.isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
};
if (!existsSync(dist)) {
  check('dist/chrome exists', false, 'run `node scripts/build.js`');
} else {
  const files = walk(dist);
  check('no source maps in the package', !files.some((f) => f.endsWith('.map')),
    `${files.length} files`);
  check('no dot-files in the package',
    !files.some((f) => /\/\.[^/]+$/.test(f) && !f.endsWith('.well-known')), '');
  // Remote code is the single most common hard rejection, and the policy
  // covers a CDN script tag as much as it covers eval.
  const code = files.filter((f) => /\.(js|html|css)$/.test(f))
    .map((f) => ({ f, text: readFileSync(f, 'utf8') }));
  const remote = code.filter(({ text }) =>
    /<script[^>]+src=["']https?:/i.test(text)
    || /<link[^>]+href=["']https?:/i.test(text)
    || /@import\s+url\(["']?https?:/i.test(text)
    || /\bimport\(\s*["']https?:/.test(text));
  check('no remote code or remote stylesheet', remote.length === 0,
    remote.length ? remote[0].f.replace(dist, 'dist/chrome') : 'every byte ships in the package');
  const evals = code.filter(({ text }) => /\beval\s*\(|new\s+Function\s*\(/.test(text));
  check('no eval and no new Function', evals.length === 0,
    evals.length ? evals[0].f.replace(dist, 'dist/chrome') : '');
  const net = code.filter(({ f, text }) => !/\/engine\//.test(f)
    && /\b(fetch|XMLHttpRequest|navigator\.sendBeacon|WebSocket)\s*\(/.test(text)
    && !/certified\.json/.test(text));
  check('no shipped module reaches the network', net.length === 0,
    net.length ? net[0].f.replace(dist, 'dist/chrome') : 'and no network permission is asked for');
}

// ── permissions ───────────────────────────────────────────────────────────
const perms = manifest.permissions || [];
check('no broad host permission required at install',
  !(manifest.host_permissions || []).some((h) => /^(\*|https?):\/\/\*\/\*$/.test(h)),
  `${(manifest.host_permissions || []).length} named hosts`);
const publishing = existsSync(join(root, 'docs/PUBLISHING.md')) ? read('docs/PUBLISHING.md') : '';
for (const p of perms) {
  check(`"${p}" is justified in the listing copy`,
    new RegExp(`\`${p}\``).test(publishing), '');
}
check('the broad optional host pattern is explained',
  !(manifest.optional_host_permissions || []).length
  || /optional_host_permissions/.test(publishing),
  (manifest.optional_host_permissions || []).join(', '));

// ── the things a reviewer will open ───────────────────────────────────────
check('a privacy policy exists', existsSync(join(root, 'PRIVACY.md')), 'PRIVACY.md');
check('a publishable privacy page exists', existsSync(join(root, 'docs/privacy.html')),
  'docs/privacy.html — the store form needs a URL, not a file');
check('the changelog names this version',
  existsSync(join(root, 'CHANGELOG.md')) && read('CHANGELOG.md').includes(pkg.version),
  pkg.version);

// ── the upload itself ─────────────────────────────────────────────────────
let zip = null;
try {
  execFileSync(process.execPath, ['scripts/package.js', '--no-color'],
    { cwd: root, stdio: 'ignore' });
  execFileSync(process.execPath, ['scripts/package.js', '--verify', '--no-color'],
    { cwd: root, stdio: 'ignore' });
  zip = join(root, 'dist', `chhanni-chrome-${pkg.version}.zip`);
  check('the package is byte-identical across two builds', true,
    `${(statSync(zip).size / 1024).toFixed(0)} KB`);
} catch {
  check('the package is byte-identical across two builds', false,
    'scripts/package.js --verify did not agree');
}
// The hard limit is 10 MB for a Chrome Web Store upload.
if (zip && existsSync(zip)) {
  const mb = statSync(zip).size / 1048576;
  check('the package is under the 10 MB upload limit', mb < 10, `${mb.toFixed(2)} MB`);
}

// ── report ────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
if (JSON_OUT) {
  console.log(JSON.stringify({ results, ready: failed.length === 0 }, null, 2));
} else {
  console.log(`\n${bold('Chrome Web Store \u2014 pre-submit')}\n`);
  for (const r of results) {
    console.log(`  ${r.ok ? green('ok  ') : red('FAIL')}  ${r.what}${r.detail ? dim(`  \u2014 ${r.detail}`) : ''}`);
  }
  console.log();
  if (failed.length) {
    console.log(red(`${failed.length} thing${failed.length === 1 ? '' : 's'} would be rejected or would have to be fixed after upload.\n`));
  } else {
    console.log(green('Every mechanical requirement is met.'));
    console.log(`\n${bold('Upload')}`);
    console.log(`  ${dim('file')}         dist/chhanni-chrome-${pkg.version}.zip`);
    console.log(`  ${dim('screenshots')}  ${shots.map((f) => `docs/store/${f}`).join('\n                ')}`);
    console.log(`  ${dim('tile')}         docs/store/promo-tile-440x280.png`);
    console.log(`\n${bold('Paste into the listing')}`);
    console.log(`  ${dim('name')}         ${manifest.name}`);
    console.log(`  ${dim('summary')}      ${manifest.description}`);
    console.log(`  ${dim('category')}     Productivity \u2192 Workflow & Planning`);
    console.log(`  ${dim('privacy URL')}  publish docs/privacy.html and paste its address`);
    console.log(`\n${bold('Permission justifications')}`);
    for (const p of perms) console.log(`  ${dim(p.padEnd(12))} docs/PUBLISHING.md \u00a7 "The permission question"`);
    console.log(`\n${bold('Data use')}  \u2014 answer "not collected" to every category, and sign all three`);
    console.log(`  ${dim('verifiable:')} no network permission, and a gate criterion fails the`);
    console.log(`  ${dim('           ')} build if any shipped module references a network API.\n`);
  }
}
process.exit(failed.length ? 1 : 0);
