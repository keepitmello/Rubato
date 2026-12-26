// The LiveKit side every caller shares: the server's config file and room tokens. The key pair is
// made once and kept in ~/.rubato/call/livekit.yaml (0600); the rest of that file is rewritten on
// every start so a change here reaches the next start.
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccessToken, RoomAgentDispatch, RoomConfiguration } from 'livekit-server-sdk';
import { findExecutable } from './executables.mjs';

export const AGENT_NAME = 'rubato-companion-call';
export const CALL_HOME = process.env.RUBATO_CALL_HOME ?? path.join(os.homedir(), '.rubato', 'call');
export const LIVEKIT_PORT = Number(process.env.RUBATO_CALL_LIVEKIT_PORT ?? 7880);
export const CONTROL_PORT = Number(process.env.RUBATO_CALL_CONTROL_PORT ?? 18790);
export const HOST = '127.0.0.1';

export function livekitConfig(file = path.join(CALL_HOME, 'livekit.yaml')) {
  const kept = existsSync(file) ? readFileSync(file, 'utf8').match(/^keys:\n\s+(\S+):\s*(\S+)/m) : null;
  const key = kept?.[1] ?? `rubato${randomBytes(6).toString('hex')}`;
  const secret = kept?.[2] ?? randomBytes(32).toString('base64url');
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Signalling stays on loopback. Media advertises this Mac's own interface addresses (Wi-Fi,
  // Tailscale): browsers never pair a loopback ICE candidate, so 127.0.0.1 leaves a page stuck
  // connecting, and a phone reaches the Mac only through a real address.
  writeFileSync(file, [
    `port: ${LIVEKIT_PORT}`,
    `bind_addresses: ["${HOST}"]`,
    'rtc:',
    `  tcp_port: ${LIVEKIT_PORT + 1}`,
    '  port_range_start: 50000',
    '  port_range_end: 50100',
    '  use_external_ip: false',
    'keys:',
    `  ${key}: ${secret}`,
    'logging:',
    '  level: info',
    '',
  ].join('\n'), { mode: 0o600 });
  return { file, key, secret, url: `ws://${HOST}:${LIVEKIT_PORT}` };
}

/** A token for the person's device in `room`; joining it sends the call worker in with `job`. */
export async function roomToken({ key, secret }, room, job) {
  const grant = new AccessToken(key, secret, { identity: 'caller', ttl: '2h' });
  grant.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true });
  grant.roomConfig = new RoomConfiguration({
    agents: [new RoomAgentDispatch({ agentName: AGENT_NAME, metadata: JSON.stringify(job) })],
  });
  return grant.toJwt();
}

/** livekit-server by absolute path: the engine runs under launchd, whose PATH has no Homebrew. */
export function livekitServerPath(env = process.env, options = {}) {
  return findExecutable('livekit-server', env, { ...options, override: env.RUBATO_LIVEKIT_SERVER, vendor: 'livekit',
    fallback: (options.platform ?? process.platform) === 'win32' ? [] : ['/opt/homebrew/bin/livekit-server', '/usr/local/bin/livekit-server'] });
}

/**
 * Fixed, non-versioned location for Windows `livekit-server.exe` (%LOCALAPPDATA%\Rubato\call\livekit-server.exe).
 * Windows Defender Firewall keys per-application inbound rules by full executable path; running from
 * `%LOCALAPPDATA%\Rubato\rt\<12-char-hash>\...` changes the path on every Rubato update and retriggers
 * the firewall alert each time. Must match `RUBATO_LIVEKIT_PROGRAM` in packaging/livekit-firewall.nsh.
 */
export function stableLivekitServerPath(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return null;
  const home = env.USERPROFILE || env.HOME || options.home || os.homedir();
  const localAppData = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : null);
  if (!localAppData) return null;
  return path.win32.join(localAppData, 'Rubato', 'call', 'livekit-server.exe');
}

function sameFileContent(a, b) {
  try {
    if (statSync(a).size !== statSync(b).size) return false;
    const hashA = createHash('sha256').update(readFileSync(a)).digest('hex');
    const hashB = createHash('sha256').update(readFileSync(b)).digest('hex');
    return hashA === hashB;
  } catch {
    return false;
  }
}

/**
 * On Windows, copies the bundled `livekit-server.exe` to its stable per-user path when missing or
 * changed so Windows Defender Firewall rules keep matching across Rubato updates. Respects explicit
 * `RUBATO_LIVEKIT_SERVER` overrides and falls back to `sourcePath` if staging fails.
 */
export function prepareLivekitServerPath(sourcePath, env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  if (!sourcePath || platform !== 'win32') return sourcePath;
  if (typeof env.RUBATO_LIVEKIT_SERVER === 'string' && env.RUBATO_LIVEKIT_SERVER.trim()) return sourcePath;
  const target = options.target ?? stableLivekitServerPath(env, options);
  if (!target) return sourcePath;
  if (path.win32.resolve(sourcePath).toLowerCase() === path.win32.resolve(target).toLowerCase()) return sourcePath;
  if (existsSync(target) && sameFileContent(sourcePath, target)) return target;
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(sourcePath, temp);
    renameSync(temp, target);
    return target;
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch {}
    options.say?.('call livekit stable staging failed; using source path', { target, reason: error.message });
    return sourcePath;
  }
}
