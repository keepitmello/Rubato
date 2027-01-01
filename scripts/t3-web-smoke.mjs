#!/usr/bin/env node
// Headless Chromium smoke test for the built T3/Rubato web client (`apps/web/dist`).
// Unlike `apps/web/scripts/verify-built-boot.ts` (which only checks that React replaced
// `#boot-shell`), this smoke test also fails if:
//   - Any uncaught `pageerror` occurs during boot or initial render.
//   - React's root ErrorBoundary ("Something went wrong." / "문제가 발생했습니다.") renders.
//   - A fatal JS/React exception is logged to `console.error`.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORIGIN = 'http://t3-boot.test';
const CLIENT_SETTINGS_STORAGE_KEY = 't3code:client-settings:v1';
export const DEFAULT_SMOKE_ROUTES = [
  '/',
  '/settings/providers',
  '/settings/companion',
  '/settings/models',
  '/settings/memory',
  '/settings/connections',
  '/settings/general',
];
const STUB_AUTH_SESSION = JSON.stringify({
  authenticated: true,
  auth: {
    policy: 'loopback-browser',
    bootstrapMethods: ['one-time-token'],
    sessionMethods: ['browser-session-cookie'],
    sessionCookieName: 't3_session',
  },
  sessionMethod: 'browser-session-cookie',
  expiresAt: '2030-01-01T00:00:00.000Z',
});
const STUB_ENVIRONMENT_DESCRIPTOR = JSON.stringify({
  environmentId: 'smoke-local',
  label: 'Smoke Local',
  platform: { os: 'linux', arch: 'arm64' },
  serverVersion: '0.0.0-smoke',
  capabilities: { repositoryIdentity: true },
});
const ERROR_BOUNDARY_PATTERNS = [
  /Something went wrong\./i,
  /문제가 발생했습니다\./,
  /An unexpected router error occurred\./i,
];
const STUCK_GATE_PATTERNS = [
  /Still connecting[\s\S]{0,120}could not confirm this workspace/i,
  /Could not read settings/i,
];
const ERROR_REPORT_STACK_RE = /(?:Error report|오류 보고서)[\s\S]{0,400}\b(?:TypeError|ReferenceError|RangeError|SyntaxError):/i;
const FATAL_CONSOLE_ERROR_RE = /\b(?:Uncaught|TypeError:|ReferenceError:|RangeError:|SyntaxError:|The above error occurred in)\b/;

export function detectCrashSignals({
  bootErrorVisible = false,
  pageErrors = [],
  consoleErrors = [],
  bodyText = '',
  rootMounted = true,
}) {
  const reasons = [];
  if (bootErrorVisible) {
    reasons.push('Boot error fallback (#boot-error-reload) was rendered.');
  }
  if (!rootMounted) {
    reasons.push('React did not mount into #root.');
  }
  for (const err of pageErrors) {
    reasons.push(`Uncaught pageerror: ${err}`);
  }
  const text = String(bodyText || '');
  for (const pattern of ERROR_BOUNDARY_PATTERNS) {
    if (pattern.test(text)) {
      reasons.push(`Root ErrorBoundary rendered (matched ${pattern}):\n${text.slice(0, 600)}`);
      break;
    }
  }
  for (const pattern of STUCK_GATE_PATTERNS) {
    if (pattern.test(text)) {
      reasons.push(`App stalled before mounting main shell (matched ${pattern}):\n${text.slice(0, 600)}`);
      break;
    }
  }
  if (ERROR_REPORT_STACK_RE.test(text)) {
    reasons.push(`Error report with JS exception rendered:\n${text.slice(0, 600)}`);
  }
  for (const msg of consoleErrors) {
    if (FATAL_CONSOLE_ERROR_RE.test(msg)) {
      reasons.push(`Fatal console.error: ${msg}`);
    }
  }
  return reasons;
}

function findFallbackChromeExecutable() {
  if (process.env.RUBATO_CHROME_BIN && existsSync(process.env.RUBATO_CHROME_BIN)) {
    return process.env.RUBATO_CHROME_BIN;
  }
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const pwCache = path.join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(pwCache)) {
    const entries = readdirSync(pwCache)
      .filter((n) => n.startsWith('chromium-') || n.startsWith('chromium_headless_shell-'))
      .sort()
      .reverse();
    for (const entry of entries) {
      for (const rel of [
        'chrome-linux-arm64/chrome',
        'chrome-linux64/chrome',
        'chrome-linux/chrome',
        'chrome-headless-shell-linux-arm64/chrome-headless-shell',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ]) {
        const candidate = path.join(pwCache, entry, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

async function launchChromium(chromium) {
  const explicit = process.env.RUBATO_CHROME_BIN;
  if (explicit && existsSync(explicit)) {
    return chromium.launch({ headless: true, executablePath: explicit });
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    const fallback = findFallbackChromeExecutable();
    if (!fallback) throw err;
    console.log(`[web-smoke] Using fallback Chromium binary: ${fallback}`);
    return chromium.launch({ headless: true, executablePath: fallback });
  }
}

function parseArgs(argv) {
  const opts = {
    t3Dir: process.env.T3_SOURCE ? path.resolve(process.env.T3_SOURCE) : path.join(homedir(), '.rubato', 't3-source'),
    timeoutMs: 60_000,
    settleMs: 1_500,
    routeSettleMs: 500,
    routes: DEFAULT_SMOKE_ROUTES,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--t3' && argv[i + 1]) opts.t3Dir = path.resolve(argv[++i]);
    else if (arg === '--timeout' && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--settle-ms' && argv[i + 1]) opts.settleMs = Number(argv[++i]);
    else if (arg === '--route-settle-ms' && argv[i + 1]) opts.routeSettleMs = Number(argv[++i]);
    else if (arg === '--routes' && argv[i + 1]) {
      opts.routes = argv[++i]
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean);
    }
  }
  return opts;
}

async function runCli(argv) {
  const { t3Dir, timeoutMs, settleMs, routeSettleMs, routes } = parseArgs(argv);
  const webDir = path.join(t3Dir, 'apps', 'web');
  const distDir = path.join(webDir, 'dist');
  const indexHtml = path.join(distDir, 'index.html');

  if (!existsSync(indexHtml)) {
    console.error(`[web-smoke] Missing built web app at ${indexHtml}. Run the web build first.`);
    process.exit(1);
  }

  const requireFromWeb = createRequire(path.join(webDir, 'package.json'));
  const { chromium } = requireFromWeb('playwright');

  const started = Date.now();
  console.log(`[web-smoke] Launching headless Chromium against ${distDir}`);
  const browser = await launchChromium(chromium);
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    // Seed completed onboarding so FirstRunGate opens the full main app shell (sidebar + workspace)
    // instead of stopping at the offline "Still connecting" recovery screen.
    await context.addInitScript(
      ({ key, value }) => {
        try {
          window.localStorage.setItem(key, value);
        } catch {
          // Ignore restricted origins before navigation.
        }
      },
      {
        key: CLIENT_SETTINGS_STORAGE_KEY,
        value: JSON.stringify({ onboardingCompletedAt: '2026-01-01T00:00:00.000Z' }),
      },
    );
    const page = await context.newPage();
    let pageErrors = [];
    let consoleErrors = [];

    page.on('pageerror', (error) => {
      pageErrors.push(error?.stack || error?.message || String(error));
    });
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      const safePathname = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const filePath = path.resolve(distDir, safePathname);
      const isInsideDist = filePath.startsWith(distDir + path.sep);
      const isAsset = isInsideDist && statSync(filePath, { throwIfNoEntry: false })?.isFile();
      if (isAsset) return route.fulfill({ path: filePath });
      if (url.pathname === '/api/auth/session') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: STUB_AUTH_SESSION,
        });
      }
      if (url.pathname === '/.well-known/t3/environment') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: STUB_ENVIRONMENT_DESCRIPTOR,
        });
      }
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.well-known/')) {
        return route.fulfill({ status: 503, body: '' });
      }
      return route.fulfill({ path: indexHtml });
    });

    const failures = [];
    for (let idx = 0; idx < routes.length; idx += 1) {
      const routePath = routes[idx].startsWith('/') ? routes[idx] : `/${routes[idx]}`;
      pageErrors = [];
      consoleErrors = [];

      await page.goto(`${ORIGIN}${routePath}`, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      const settled = await page.waitForSelector('#root > :not(#boot-shell), #boot-error-reload', {
        timeout: timeoutMs,
      });

      const bootErrorVisible = await settled.evaluate((node) => node.id === 'boot-error-reload');
      const waitTime = idx === 0 ? settleMs : routeSettleMs;
      if (!bootErrorVisible && waitTime > 0) {
        await page.waitForTimeout(waitTime);
      }

      const { bodyText, rootMounted } = await page.evaluate(() => {
        const root = document.getElementById('root');
        const nonSplash = root ? root.querySelector(':scope > :not(#boot-shell)') : null;
        return {
          bodyText: document.body?.innerText || '',
          rootMounted: Boolean(nonSplash),
        };
      });

      const reasons = detectCrashSignals({
        bootErrorVisible,
        pageErrors,
        consoleErrors,
        bodyText,
        rootMounted,
      });
      if (reasons.length > 0) {
        failures.push({ routePath, reasons });
      }
    }

    const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
    if (failures.length > 0) {
      console.error(`\n[web-smoke] FAILED on ${failures.length}/${routes.length} route(s) (${elapsedSec}s):`);
      for (const { routePath, reasons } of failures) {
        console.error(`\nRoute ${routePath}:`);
        for (const reason of reasons) {
          console.error(`- ${reason}`);
        }
      }
      process.exit(1);
    }

    console.log(
      `[web-smoke] Passed: ${routes.length} route(s) (${routes.join(', ')}) booted and rendered cleanly in ${elapsedSec}s.`,
    );
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error('[web-smoke] Unexpected failure:', err);
    process.exit(1);
  });
}
