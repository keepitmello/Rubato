// The Windows app stages a full CLI in the distro. Use that exact executable
// even if the SSH account has no Node or has an older source install. Never
// let an unavailable desktop home fall through to an SSH-managed `serve`.
const desktopProbe = String.raw`set -e
RUBATO_HOME="$HOME/.t3"
case "$T3CODE_HOME" in /*) RUBATO_HOME="$T3CODE_HOME" ;; esac
set -u
RUBATO_RECORD="$RUBATO_HOME/userdata/server-runtime.json"
if [ -d "$RUBATO_HOME/wsl-runtime" ] || [ -f "$RUBATO_RECORD" ]; then
  unavailable() {
    echo 'The desktop backend is unavailable or changed. Reconnect when it is ready.' >&2
    exit 1
  }
  [ -r "$RUBATO_RECORD" ] || unavailable
  RUBATO_SNAPSHOT="$(cat "$RUBATO_RECORD")"
  RUBATO_PID="$(printf '%s\n' "$RUBATO_SNAPSHOT" | sed -n 's/.*"pid":[[:space:]]*\([0-9][0-9]*\).*/\1/p')"
  case "$RUBATO_PID" in ''|0*|*[!0-9]*) unavailable ;; esac
  [ "$(ps -o uid= -p "$RUBATO_PID" | tr -d '[:space:]')" = "$(id -u)" ] || unavailable
  RUBATO_EXE=""
  if [ -d "$RUBATO_HOME/wsl-runtime" ]; then
    RUBATO_STAGED="$(cd "$RUBATO_HOME/wsl-runtime" && pwd -P)"
    RUBATO_PROCESS="$(readlink "/proc/$RUBATO_PID/exe" 2>/dev/null || true)"
    case "$RUBATO_PROCESS" in
      "$RUBATO_STAGED"/*/bin/node) RUBATO_EXE="$(dirname "$(dirname "$RUBATO_PROCESS")")/t3" ;;
      "$RUBATO_STAGED"/*/t3) RUBATO_EXE="$RUBATO_PROCESS" ;;
    esac
  fi
  if [ -z "$RUBATO_EXE" ]; then ensure_remote_node_path || true; fi
  rubato_cli() {
    if [ -n "$RUBATO_EXE" ]; then
      "$RUBATO_EXE" "$@"
    else
      RUBATO_SSH_EXTERNAL=1 node .rubato/t3-remote-server.mjs "$@"
    fi
  }
  RUBATO_RUNTIME="$(rubato_cli __ssh-helper runtime-port "$RUBATO_RECORD")" || unavailable
  set -- $RUBATO_RUNTIME
  [ "$1" = "$RUBATO_PID" ] || unavailable
  rubato_cli __ssh-helper home-owned "$RUBATO_HOME" || unavailable
  # The owner publishes only after listening. Recheck its generation (including
  # ownerId) and probe the environment API through the actual tunnel below.
  [ "$(cat "$RUBATO_RECORD")" = "$RUBATO_SNAPSHOT" ] || unavailable
  if [ -n "@@PAIR@@" ]; then
    [ "@@PAIR@@" = 0 ] || [ "$2" = "@@PAIR@@" ] || unavailable
    rubato_cli auth pairing create --base-dir "$RUBATO_HOME" --json
  elif [ "$3" = "::1" ]; then
    printf '{"remotePort":%s,"remoteHost":"::1","serverKind":"external"}\n' "$2"
  else
    printf '{"remotePort":%s,"serverKind":"external"}\n' "$2"
  fi
  exit 0
fi
`;

const probeBuilder = `function rubatoDesktopProbe(input: RemoteT3RunnerOptions | undefined, pairingPort?: number): string {
  if (input?.nodeScriptPath !== ".rubato/t3-remote-server.mjs") return "";
  return buildRemoteNodeEnvScript(input) + "\\n" + ${JSON.stringify(desktopProbe)}
    .replaceAll("@@PAIR@@", pairingPort === undefined ? "" : String(pairingPort));
}

`;

export const sshAuthEdits = {
  'packages/ssh/src/tunnel.ts': [
    ['export function buildRemoteLaunchScript(', probeBuilder],
    ['return applyScriptPlaceholders(REMOTE_LAUNCH_SCRIPT, {',
      'return rubatoDesktopProbe(input) + applyScriptPlaceholders(REMOTE_LAUNCH_SCRIPT, {', 'replace'],
    ['function buildRemotePairingScript(stateKey: string, input?: RemoteT3RunnerOptions): string {\n  return applyScriptPlaceholders(REMOTE_PAIRING_SCRIPT, {',
      'function buildRemotePairingScript(stateKey: string, input?: RemoteT3RunnerOptions, port?: number): string {\n  return rubatoDesktopProbe(input, port ?? 0) + applyScriptPlaceholders(REMOTE_PAIRING_SCRIPT, {', 'replace'],
    ['  runner?: RemoteT3RunnerOptions,\n): Effect.fn.Return<\n  {\n    readonly credential: string;', '  runner?: RemoteT3RunnerOptions,\n  port?: number,\n): Effect.fn.Return<\n  {\n    readonly credential: string;', 'replace'],
    ['stdin: buildRemotePairingScript(stateKey, runner),', 'stdin: buildRemotePairingScript(stateKey, runner, port),', 'replace'],
    ['issueRemotePairingToken(entry.target, authOptions, runner),', 'issueRemotePairingToken(entry.target, authOptions, runner, entry.remotePort),', 'replace'],
    ['          baseUrl: input.httpBaseUrl,\n          timeoutMs: SSH_READY_TIMEOUT_MS,',
      '          baseUrl: input.httpBaseUrl,\n          ...(input.remoteServerKind === "external" ? { path: "/.well-known/t3/environment" } : {}),\n          timeoutMs: SSH_READY_TIMEOUT_MS,', 'replace'],
    ['              baseUrl: entry.httpBaseUrl,\n              timeoutMs: SSH_TUNNEL_READY_PROBE_TIMEOUT_MS,',
      '              baseUrl: entry.httpBaseUrl,\n              ...(entry.remoteServerKind === "external" ? { path: "/.well-known/t3/environment" } : {}),\n              timeoutMs: SSH_TUNNEL_READY_PROBE_TIMEOUT_MS,', 'replace'],
    ['        if (!stopRemote) {', '        if (!stopRemote || tunnelEntry.remoteServerKind === "external") {', 'replace'],
    ['        preferredPorts.delete(key);\n        const launcherId = yield* resolveLauncherId;',
      '        preferredPorts.delete(key);\n        if (entry?.remoteServerKind === "external") return;\n        const launcherId = yield* resolveLauncherId;', 'replace'],
  ],
};
