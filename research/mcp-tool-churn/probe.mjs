// Ask a published MCP server for its own tool list, by running it.
// Both handshakes: pre-2026-07-28 servers want initialize first; newer ones are stateless.
import { spawn } from 'node:child_process';

export function askTools(cmd, args, { timeoutMs = 90000, env = {} } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env, NO_UPDATE_NOTIFIER: '1' },
    });
    let out = '', err = '', done = false;
    const finish = (r) => { if (done) return; done = true; try { p.kill('SIGKILL'); } catch {} resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, why: 'timeout', err: err.slice(-300) }), timeoutMs);

    p.stdout.on('data', (d) => {
      out += d;
      for (const line of out.split('\n')) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        let m; try { m = JSON.parse(t); } catch { continue; }
        if (m.id === 2 && m.result?.tools) { clearTimeout(timer); finish({ ok: true, tools: m.result.tools }); }
        if (m.id === 2 && m.error) { clearTimeout(timer); finish({ ok: false, why: 'rpc:' + (m.error.message || '').slice(0, 80) }); }
      }
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); finish({ ok: false, why: 'spawn:' + e.code }); });
    p.on('exit', (c) => { clearTimeout(timer); finish({ ok: false, why: `exit:${c}`, err: err.slice(-300) }); });

    const send = (o) => { try { p.stdin.write(JSON.stringify(o) + '\n'); } catch {} };
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'churn-probe', version: '1' } } });
    setTimeout(() => {
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    }, 700);
  });
}
