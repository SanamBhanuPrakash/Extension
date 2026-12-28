/*
 * Read tool definitions out of a published tarball WITHOUT running it.
 *
 * The execution harness is the better instrument and produced the ground
 * truth below, but running 1,200 third-party packages is a real risk and was
 * refused. This reads the same artifacts as text instead: parse the shipped
 * JavaScript and collect object literals that carry both a `name` and a
 * `description` string, plus the `server.tool("name", "desc", ...)` call form.
 *
 * A parser that has not been scored is a guess. This one is measured against
 * the 100 versions that were actually executed, and the score is reported
 * with the result rather than assumed.
 */
import { parse } from 'acorn';
import * as walk from 'acorn-walk';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const str = (n) => (n?.type === 'Literal' && typeof n.value === 'string') ? n.value
  : (n?.type === 'TemplateLiteral' && n.expressions.length === 0) ? n.quasis.map(q => q.value.cooked).join('')
  : null;

export function toolsFromDir(dir) {
  const found = new Map();
  const files = [];
  (function walkDir(d, depth = 0) {
    if (depth > 8) return;
    let entries; try { entries = readdirSync(d); } catch { return; }
    for (const e of entries) {
      if (e === 'node_modules' || e === '.git') continue;
      const p = join(d, e);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walkDir(p, depth + 1);
      else if (/\.(js|mjs|cjs)$/.test(e) && st.size < 12e6) files.push(p);
    }
  })(dir);

  for (const f of files) {
    let src; try { src = readFileSync(f, 'utf8'); } catch { continue; }
    if (!/description/.test(src)) continue;
    let ast;
    for (const opts of [{ ecmaVersion: 'latest', sourceType: 'module' },
                        { ecmaVersion: 'latest', sourceType: 'script' }]) {
      try { ast = parse(src, opts); break; } catch { ast = null; }
    }
    if (!ast) continue;

    walk.simple(ast, {
      ObjectExpression(node) {
        let name = null, desc = null, hasSchema = false;
        for (const p of node.properties) {
          if (p.type !== 'Property' || p.computed) continue;
          const k = p.key.name ?? p.key.value;
          if (k === 'name') name = str(p.value);
          else if (k === 'description') desc = str(p.value);
          else if (k === 'inputSchema' || k === 'input_schema' || k === 'parameters') hasSchema = true;
        }
        // A tool has a snake/kebab/camel identifier name and a description.
        // Requiring a schema as well would miss the no-argument tools, so the
        // name shape does the filtering and the score says how well.
        if (name && desc && /^[a-zA-Z][a-zA-Z0-9_.-]{1,60}$/.test(name) && desc.length > 8) {
          const prev = found.get(name);
          if (!prev || (hasSchema && !prev.hasSchema) || desc.length > prev.description.length) {
            found.set(name, { name, description: desc, hasSchema });
          }
        }
      },
      CallExpression(node) {
        const callee = node.callee;
        const m = callee?.type === 'MemberExpression' ? (callee.property.name ?? callee.property.value) : null;
        if (!/^(tool|registerTool|addTool)$/.test(m || '')) return;
        const name = str(node.arguments[0]);
        const desc = str(node.arguments[1]);
        if (name && desc && /^[a-zA-Z][a-zA-Z0-9_.-]{1,60}$/.test(name) && desc.length > 8
            && !found.has(name)) found.set(name, { name, description: desc, hasSchema: true });
      },
    });
  }
  return [...found.values()];
}
