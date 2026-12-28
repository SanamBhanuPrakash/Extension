#!/usr/bin/env node
/**
 * PRIVACY.md as a page somebody can link to.
 *
 * The store form asks for a privacy policy URL. A file in a repository is
 * not a URL, and a second hand-written copy of the policy is a second thing
 * to forget to update — which for a privacy policy is not a documentation
 * problem but a statement that is no longer true.
 *
 * So the page is generated from the Markdown, every build, and
 * `check-docs.js` fails if the two drift apart. GitHub Pages serving
 * `docs/` publishes it; the address goes in the listing.
 *
 *   node scripts/privacy-page.js
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The small Markdown subset PRIVACY.md actually uses. */
function inline(s) {
  return escape(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, h) =>
      `<a href="${h.replace(/\.md$/, '.html')}">${t}</a>`);
}

export function render(md) {
  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };

  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) { closeList(); continue; }

    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }

    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    if (ul) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    if (/^\s{2,}\S/.test(raw) && list) { out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, ` ${inline(line.trim())}</li>`); continue; }
    if (/^---+$/.test(line)) { closeList(); out.push('<hr>'); continue; }

    if (list) { out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, ` ${inline(line.trim())}</li>`); continue; }
    // Join wrapped paragraph lines rather than making each one a paragraph.
    if (out.length && out[out.length - 1].startsWith('<p>') && !out[out.length - 1].endsWith('</p>')) {
      out[out.length - 1] += ` ${inline(line)}`;
    } else {
      out.push(`<p>${inline(line)}`);
    }
  }
  closeList();
  return out.map((b) => (b.startsWith('<p>') && !b.endsWith('</p>') ? `${b}</p>` : b)).join('\n');
}

export function page(md, version) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chhanni — Privacy</title>
<meta name="description" content="What Chhanni stores, where it stores it, and what it never sends.">
<style>
  :root {
    color-scheme: light dark;
    --text: #16161a; --muted: #5f6166; --faint: #96969e;
    --line: rgba(18,18,24,.09); --bg: #fbfaf9; --card: #fff;
  }
  @media (prefers-color-scheme: dark) {
    :root { --text: #ededef; --muted: #8b8b93; --faint: #5f5f67;
            --line: rgba(255,255,255,.09); --bg: #0a0a0b; --card: #0f0f11; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 400 16px/1.65 ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main { max-width: 42rem; margin: 0 auto; padding: 72px 20px 96px; }
  h1 { font-size: 30px; font-weight: 600; letter-spacing: -.028em; margin: 0 0 6px; }
  h2 { font-size: 19px; font-weight: 600; letter-spacing: -.02em; margin: 44px 0 10px;
       padding-top: 22px; border-top: 1px solid var(--line); }
  h3 { font-size: 15px; font-weight: 600; margin: 26px 0 6px; }
  p, li { color: var(--muted); }
  li { margin-bottom: 8px; }
  ul, ol { padding-left: 1.2em; }
  strong { color: var(--text); font-weight: 580; }
  code { font: 400 .875em ui-monospace, SFMono-Regular, 'Cascadia Mono', Consolas, Menlo, monospace;
         background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; }
  a { color: inherit; text-decoration: underline; text-underline-offset: 2px;
      text-decoration-color: var(--faint); }
  a:hover { text-decoration-color: currentColor; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 36px 0; }
  footer { margin-top: 56px; padding-top: 20px; border-top: 1px solid var(--line);
           font-size: 13px; color: var(--faint); }
</style>
<main>
${render(md)}
<footer>Chhanni ${escape(version)} &middot; generated from PRIVACY.md &middot;
this page is the policy, not a summary of it.</footer>
</main>
</html>
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const md = readFileSync(join(root, 'PRIVACY.md'), 'utf8');
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  writeFileSync(join(root, 'docs', 'privacy.html'), page(md, version));
  console.log('docs/privacy.html written from PRIVACY.md');
}
