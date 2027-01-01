import { spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function createLogBuffer({ maxLines = 500, maxChars = 128 * 1024, maxLine = 4096 } = {}) {
  const lines = [];
  let chars = 0;
  const partial = { stdout: '', stderr: '' };

  const push = (text) => {
    const line = text.length > maxLine ? `${text.slice(0, maxLine)}…` : text;
    lines.push(line);
    chars += line.length;
    while (lines.length > maxLines || (chars > maxChars && lines.length > 1)) chars -= lines.shift().length;
  };

  return {
    pushLine: (line) => push(String(line ?? '').replace(/\r$/, '')),
    pushChunk(stream, chunk) {
      const key = stream === 'stderr' ? 'stderr' : 'stdout';
      const prefix = key === 'stderr' ? '[stderr] ' : '';
      const parts = (partial[key] + chunk.toString('utf8')).replace(/\r\n?/g, '\n').split('\n');
      partial[key] = parts.pop() ?? '';
      if (partial[key].length > maxLine) {
        push(`${prefix}${partial[key].slice(0, maxLine)}…`);
        partial[key] = '';
      }
      for (const part of parts) push(`${prefix}${part}`);
    },
    flush() {
      for (const key of ['stdout', 'stderr']) {
        if (!partial[key]) continue;
        push(`${key === 'stderr' ? '[stderr] ' : ''}${partial[key]}`);
        partial[key] = '';
      }
    },
    list: (tail) => (Number.isInteger(tail) && tail >= 0 ? (tail ? lines.slice(-tail) : []) : lines.slice()),
    clear() {
      lines.length = 0;
      chars = 0;
      partial.stdout = '';
      partial.stderr = '';
    },
  };
}

export function allocatePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer().unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : port ? resolve(port) : reject(new Error('No free port'))));
    });
  });
}

export function windowsTaskkillCandidates(env = process.env) {
  const roots = [env.SystemRoot, env.WINDIR].filter((v) => typeof v === 'string' && v.trim());
  const list = roots.map((r) => path.win32.join(r, 'System32', 'taskkill.exe'));
  return [...new Set([...list, 'taskkill.exe'])];
}

export function buildSpawnOptions({ cwd, env, platform = process.platform }) {
  return platform === 'win32'
    ? { cwd, env, shell: true, detached: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    : { cwd, env, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] };
}

function runTaskkill(pid, env, runSync = spawnSync) {
  for (const bin of windowsTaskkillCandidates(env)) {
    try {
      const res = runSync(bin, ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 4_000 });
      if (res && !res.error) return true;
    } catch {}
  }
  return false;
}

export function killProcessTreeSync(pid, { platform = process.platform, env = process.env, runSync = spawnSync, killFn = process.kill } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (platform === 'win32') {
    if (!runTaskkill(pid, env, runSync)) try { killFn(pid, 'SIGKILL'); } catch {}
    return;
  }
  try { killFn(-pid, 'SIGKILL'); } catch { try { killFn(pid, 'SIGKILL'); } catch {} }
}

export async function killProcessTree(child, { platform = process.platform, env = process.env, graceMs = 3_000, runSync = spawnSync, killFn = process.kill } = {}) {
  if (!child || !Number.isInteger(child.pid) || child.pid <= 0) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => { child.once('exit', resolve); child.once('close', resolve); });
  if (platform === 'win32') {
    if (!runTaskkill(child.pid, env, runSync)) try { child.kill('SIGKILL'); } catch {}
    await Promise.race([exited, delay(Math.min(graceMs, 2_000))]);
    return;
  }
  const send = (sig) => { try { killFn(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };
  send('SIGTERM');
  const clean = await Promise.race([exited.then(() => true), delay(graceMs).then(() => false)]);
  if (!clean && child.exitCode === null && child.signalCode === null) {
    send('SIGKILL');
    await Promise.race([exited, delay(1_500)]);
  }
  for (let i = 0; i < 20; i += 1) {
    try { killFn(-child.pid, 0); } catch { break; }
    await delay(15);
  }
}

function probeOnce(port, reqPath, timeoutMs, signal) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; signal?.removeEventListener('abort', onAbort); resolve(v); } };
    const req = http.get({ host: '127.0.0.1', port, path: reqPath, timeout: timeoutMs, agent: false }, (res) => {
      res.resume();
      finish({ ok: true, status: res.statusCode ?? 0 });
    });
    const onAbort = () => { req.destroy(); finish({ ok: false, aborted: true }); };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => { req.destroy(); finish({ ok: false }); });
    req.on('error', (err) => finish({ ok: false, err }));
  });
}

export async function waitForHealth({ port, healthcheck = '/', explicit = false, timeoutMs = 15_000, signal, isExited, getExit, getTail }) {
  const deadline = Date.now() + timeoutMs;
  let waitMs = 40;
  let last = '';
  const abortErr = () => Object.assign(new Error('Startup aborted'), { code: 'ABORT_ERR', status: 409 });

  while (Date.now() < deadline) {
    if (signal?.aborted) throw abortErr();
    if (isExited()) {
      const info = getExit();
      const tail = getTail().slice(-5).join(' | ');
      throw new Error(`Server exited before healthy (${info.error?.message ?? `code=${info.code}, signal=${info.signal}`})${tail ? `: ${tail}` : ''}`);
    }
    const res = await probeOnce(port, healthcheck, Math.min(1_000, Math.max(100, deadline - Date.now())), signal);
    if (res.aborted || signal?.aborted) throw abortErr();
    if (res.ok) {
      if (explicit ? (res.status >= 200 && res.status < 400) : (res.status >= 200 && res.status < 500)) return;
      last = `HTTP ${res.status}`;
    } else if (res.err) {
      last = res.err.code || res.err.message;
    }
    if (isExited()) continue;
    await delay(Math.min(waitMs, Math.max(10, deadline - Date.now())), undefined, { signal }).catch(() => {});
    waitMs = Math.min(250, Math.round(waitMs * 1.5));
  }
  const tail = getTail().slice(-5).join(' | ');
  throw new Error(`Server healthcheck timed out on ${healthcheck}${last ? ` (${last})` : ''}${tail ? `: ${tail}` : ''}`);
}
