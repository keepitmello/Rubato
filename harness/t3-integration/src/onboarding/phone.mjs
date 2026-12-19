// Phone onboarding ends at a verified handoff to the private QR wizard, not a claim
// that a particular phone scanned it. Never issue a credential from status or setup.
import { findBundleDir, readBundleManifest } from '../../../rubato-pi/src/runtime-paths.mjs';
import { getMobileSetupStatus, installTailscale, openTailscaleApp } from '../app/mobile-setup.mjs';
import { defaultBridgePath, readLocalBridge } from '../device-client.mjs';
import { ownsRoot } from '../external-companion/setup.mjs';

const next = {
  'not-installed': 'Install Tailscale on this computer, then sign in.',
  'needs-login': 'Sign in to Tailscale on this computer and phone using the same tailnet.',
  stopped: 'Open Tailscale and connect to the same tailnet as the phone.',
  'needs-approval': 'Ask your Tailscale administrator to approve this computer.',
  'needs-https': 'Enable MagicDNS and HTTPS certificates in Tailscale DNS settings.',
  'enabling-serve': 'Open Rubato desktop. Check Tailscale Serve routes HTTPS port 443 to Rubato, then retry.',
  'needs-testflight': 'No public TestFlight invitation is configured. Use an existing Rubato invitation or build.',
  ready: 'Install Rubato and connect Tailscale on the same tailnet. In Settings > Phone, create a private QR. On the phone choose Add environment > Scan QR code.',
};

function releaseVersion(env) {
  try {
    const bundle = findBundleDir({ env });
    return bundle ? readBundleManifest(bundle).version : null;
  } catch {
    return null; // Use the public latest APK as in Settings > Phone.
  }
}

async function verifyServe(config, host, port, env, request) {
  // A valid HTTPS listener could belong to a different app. Match the local
  // desktop port first, then exercise DNS + TLS without sending bridge credentials.
  try {
    if (!/^[a-z0-9.-]+\.ts\.net$/i.test(host)) return false;
    const bridge = readLocalBridge(defaultBridgePath(env));
    if (!bridge) return false;
    const local = new URL(bridge.url);
    if (local.hostname !== '127.0.0.1' || !local.port || !ownsRoot(config, host, port, Number(local.port))) return false;
    const key = `${host}:${port}`.toLowerCase();
    const web = Object.entries(config.Web).find(([name]) => name.toLowerCase() === key)?.[1];
    if (Object.keys(web.Handlers).some(route => route === '/pair' || route.startsWith('/pair/'))) return false;
    const response = await request(`https://${host}/`, {
      redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(4000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export async function phoneStatus(options = {}) {
  const { phone } = options;
  if (phone === 'skip') return { phone, done: true, state: 'skipped', next: null };
  if (phone !== 'android' && phone !== 'ios') {
    return { done: false, state: 'ask', next: 'Connect an Android phone or iPhone, or skip?' };
  }

  const env = options.env ?? process.env;
  const { apk, testflightUrl, tailscale } = await getMobileSetupStatus({
    ...options, env, releaseVersion: releaseVersion(env), servePort: 443,
    verifyServe: (config, host, port) => verifyServe(config, host, port, env, options.fetch ?? fetch),
  });
  const android = phone === 'android';
  const invite = /^https:\/\/testflight\.apple\.com\/join\/[a-z0-9]+\/?$/i.test(testflightUrl) ? testflightUrl : null;
  const appUrl = android ? apk.downloadUrl : invite;
  const canPair = tailscale.state === 'ready';
  const state = canPair && !appUrl ? 'needs-testflight' : tailscale.state;
  return {
    phone, done: state === 'ready', state, next: next[state], canPair,
    appUrl, tailscaleAppUrl: android ? tailscale.androidAppUrl : tailscale.iosAppUrl,
    settingsPath: '/settings/phone',
    ...(state === 'not-installed' && { actionUrl: tailscale.downloadUrl }),
    ...(state === 'needs-https' && { actionUrl: tailscale.dnsAdminUrl }),
    ...(state === 'needs-approval' && { actionUrl: 'https://login.tailscale.com/admin/machines' }),
  };
}

export async function setupPhone(options = {}) {
  const status = await phoneStatus(options);
  const install = status.state === 'not-installed';
  if (!install && status.state !== 'needs-login' && status.state !== 'stopped') return status;
  // Installers and sign-in are interactive. A successful launch isn't completion;
  // poll phoneStatus, not setupPhone, while waiting for the user.
  try {
    const result = install ? await installTailscale(options) : await openTailscaleApp(options);
    if (result.action === 'open-url') return { ...status, action: result.action, actionUrl: result.url };
    if (install) return { ...status, action: result.action, next: 'Finish the Tailscale installer and sign in, then recheck.' };
    return { ...status, action: result.action };
  } catch {
    return { ...status, action: 'open-manually' };
  }
}
