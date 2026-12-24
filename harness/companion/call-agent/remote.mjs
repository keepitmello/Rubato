// LiveKit for a phone or another computer on the person's tailnet. LiveKit's signalling listens on
// loopback only (livekit.mjs); Tailscale Serve carries one HTTPS port of this computer's tailnet name to
// it, so a device on the tailnet joins over wss with a real certificate and nothing is reachable
// from outside the tailnet (Serve, never Funnel). Media already goes straight to the host's
// interface addresses, the Tailscale one included.
//
// The mapping is made once Tailscale runs, retried until then, checked again every minute after, and
// left in place when the service stops: Serve keeps it, and the next start finds it already there. A port another tool holds is
// never taken over; the reason says so instead.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { findExecutable } from './executables.mjs';

export const REMOTE_PORT = Number(process.env.RUBATO_CALL_REMOTE_PORT ?? 7443);
export const RETRY_MS = 15_000;
/** Once reachable it is checked again this often, so a stopped Tailscale or a removed mapping stops handing out the URL. */
export const RECHECK_MS = 60_000;

/** The Tailscale CLI by absolute path: the engine runs under launchd, whose PATH has no Homebrew. */
export function tailscalePath(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const fallback = platform === 'win32'
    ? [env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files',
      env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)']
      .map(dir => path.win32.join(dir, 'Tailscale', 'tailscale.exe'))
    : ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
  if (platform === 'linux' && (env.WSL_DISTRO_NAME || env.WSL_INTEROP))
    fallback.push('/mnt/c/Program Files/Tailscale/tailscale.exe');
  return findExecutable('tailscale', env, { ...options, override: env.RUBATO_TAILSCALE, fallback });
}

export const runCli = (file, args, exec = execFile) => new Promise((resolve, reject) => {
  exec(file, args, { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim().split('\n')[0]));
    else resolve(stdout);
  });
});

/**
 * One attempt: the wss URL a tailnet device uses for LiveKit, or why there is none yet.
 * `run(args)` runs the Tailscale CLI and resolves its stdout.
 */
export async function exposeOnTailnet({ run, localPort, httpsPort = REMOTE_PORT }) {
  const status = JSON.parse(await run(['status', '--json']));
  if (status.BackendState !== 'Running') return { url: null, reason: `Tailscale is ${status.BackendState ?? 'not running'}` };
  const host = String(status.Self?.DNSName ?? '').replace(/\.$/, '');
  if (!host) return { url: null, reason: 'this computer has no tailnet name (MagicDNS off?)' };
  const target = `http://127.0.0.1:${localPort}`;
  const serve = JSON.parse((await run(['serve', 'status', '--json'])) || '{}');
  const hostPort = `${host.toLowerCase()}:${httpsPort}`;
  let held = false;
  for (const config of [...Object.values(serve.Foreground ?? {}), serve]) {
    const matchesHost = ([key]) => key.toLowerCase() === hostPort;
    if (Object.entries(config?.AllowFunnel ?? {}).some(entry => matchesHost(entry) && entry[1]))
      return { url: null, reason: `tailnet port ${httpsPort} is open to the internet (Funnel)` };
    const port = config?.TCP?.[httpsPort];
    if (port && !port.HTTPS) return { url: null, reason: `tailnet port ${httpsPort} is in use` };
    const web = Object.entries(config?.Web ?? {}).find(matchesHost)?.[1];
    const root = web?.Handlers?.['/'];
    if (root && root.Proxy !== target)
      return { url: null, reason: root.Proxy ? `tailnet port ${httpsPort} already serves ${root.Proxy}` : `tailnet port ${httpsPort} is in use` };
    held ||= root?.Proxy === target;
  }
  if (!held) await run(['serve', '--bg', `--https=${httpsPort}`, target]);
  return { url: `wss://${host}:${httpsPort}`, reason: null };
}

/**
 * Keeps LiveKit reachable on the tailnet: retried every `every` until it is, then checked every
 * `recheck` (and mapped again when the mapping went). `state()` answers { url, reason } as of the
 * last check; `url` is null while there is none.
 */
export function startTailnetExposure({ localPort, httpsPort = REMOTE_PORT, env = process.env, run, every = RETRY_MS, recheck = RECHECK_MS, log = () => {} }) {
  const cli = run ? null : tailscalePath(env);
  const exec = run ?? (cli ? args => runCli(cli, args) : null);
  let state = { url: null, reason: exec ? 'checking Tailscale' : 'Tailscale is not installed' };
  let timer = null, closed = false, said = null;
  async function attempt() {
    if (closed || !exec) return;
    try { state = await exposeOnTailnet({ run: exec, localPort, httpsPort }); }
    catch (error) { state = { url: null, reason: `Tailscale: ${error.message}` }; }
    if (closed) return;
    const line = state.url ?? state.reason;
    if (line !== said) { said = line; log(state.url ? 'call audio reachable on the tailnet' : 'call audio not on the tailnet yet', state); }
    timer = setTimeout(attempt, state.url ? recheck : every);
  }
  const ready = attempt();
  return {
    ready,
    state: () => state,
    close() { closed = true; clearTimeout(timer); },
  };
}
