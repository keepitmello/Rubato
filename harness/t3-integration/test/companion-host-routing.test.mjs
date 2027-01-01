// Regression test for the v0.2.60 startup crash introduced by ad5eae22:
// - useEnvironments() returns { isReady, environments, presentationById }, not an array.
// - EnvironmentPresentation items carry environmentId, label, connection.phase (not id or descriptor).
// - useClientSettings accepts a selector (matching Rubato tests and avoiding extra re-renders).
// - persistClientSettingsUpdate takes an updater function (current) => ClientSettings, not a patch object.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const plain = (value) => structuredClone(value);
import {
  companionHostLabel,
  normalizeCompanionHostSetting,
  resolveCompanionHostEnvironmentId,
  shouldDisablePreviousCompanionHost,
} from '../overlay/packages/client-runtime/src/state/rubatoCompanionHost.ts';

function extractBlock(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing ${marker}`);
  const open = source.indexOf('{', start);
  let bodyStart = open;
  // Skip return-type object literal for functions like `export function foo(): { ... } {`
  if (source.slice(start, open).includes('):')) {
    let depth = 1;
    let i = open + 1;
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      i++;
    }
    bodyStart = source.indexOf('{', i);
  }
  let depth = 1;
  let i = bodyStart + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    i++;
  }
  return source.slice(start, i);
}

function loadCompanionHostHooks({
  primaryEnvironmentId,
  environments,
  clientSettings,
  preparedIds = [],
}) {
  const source = readFileSync(
    new URL('../overlay/apps/web/src/state/rubatoCompanion.ts', import.meta.url),
    'utf8',
  );
  const code = stripTypeScriptTypes(
    [
      extractBlock(source, 'export function useReadyEnvironmentId('),
      extractBlock(source, 'export function useCompanionHost('),
      extractBlock(source, 'export async function switchCompanionHost('),
    ]
      .join('\n\n')
      .replace(/^export /gm, ''),
  );

  let currentSettings = { ...clientSettings };
  const saveCalls = [];
  const refreshCalls = [];
  const selectorCalls = [];
  let published = null;

  const ctx = {
    resolveCompanionHostEnvironmentId,
    normalizeCompanionHostSetting,
    shouldDisablePreviousCompanionHost,
    usePrimaryEnvironmentId: () => primaryEnvironmentId,
    // Upstream apps/web/src/state/environments.ts contract
    useEnvironments: () => ({
      isReady: true,
      environments,
      presentationById: new Map(environments.map((env) => [env.environmentId, env])),
    }),
    // Upstream apps/web/src/hooks/useSettings.ts contract (supports selector required by mocks)
    useClientSettings: (selector) => {
      selectorCalls.push(typeof selector);
      return selector ? selector(currentSettings) : currentSettings;
    },
    // Upstream apps/web/src/hooks/useSettings.ts contract (updater function, not patch object)
    persistClientSettingsUpdate: async (update) => {
      if (typeof update !== 'function') {
        throw new TypeError('update is not a function');
      }
      currentSettings = update(currentSettings);
      return currentSettings;
    },
    useMemo: (fn) => fn(),
    usePreparedConnection: (id) => (id !== null && preparedIds.includes(id) ? { _tag: 'Some' } : { _tag: 'None' }),
    Option: { isSome: (opt) => opt?._tag === 'Some' },
    rubatoCompanion: {
      saveSettings: async (envId, patch) => {
        saveCalls.push([envId, patch]);
      },
    },
    settingsRevision: 0,
    refreshing: null,
    lastEnvironment: null,
    selectedCompanionId: 'segno',
    publish: (next) => { published = next; },
    refresh: async (envId) => { refreshCalls.push(envId); },
  };

  const exports = runInNewContext(
    `${code}\n({ useReadyEnvironmentId, useCompanionHost, switchCompanionHost })`,
    ctx,
  );
  return {
    ...exports,
    getSettings: () => currentSettings,
    saveCalls,
    refreshCalls,
    selectorCalls,
    getPublished: () => published,
  };
}

function loadCompanionHostSection({
  primaryEnvironmentId,
  environments,
  clientSettings,
}) {
  const source = readFileSync(
    new URL('../overlay/apps/web/src/components/settings/RubatoCompanionSettings.tsx', import.meta.url),
    'utf8',
  );
  const section = extractBlock(source, 'function CompanionHostSection(');
  const jsxFree = section
    .replace(/return \(\s*<RubatoGroupedCard[\s\S]*?\);\s*\}$/, 'return { selectedValue, candidates, remoteOffline, handleChange };\n}');
  const code = stripTypeScriptTypes(jsxFree);
  const hooks = loadCompanionHostHooks({
    primaryEnvironmentId,
    environments,
    clientSettings,
    preparedIds: environments.filter((e) => e.connection.phase === 'connected').map((e) => e.environmentId),
  });
  const fn = runInNewContext(`${code}\nCompanionHostSection`, {
    useEnvironments: () => ({
      isReady: true,
      environments,
      presentationById: new Map(environments.map((env) => [env.environmentId, env])),
    }),
    useCompanionHost: hooks.useCompanionHost,
    useState: (initial) => [initial, () => {}],
    switchCompanionHost: hooks.switchCompanionHost,
    companionHostLabel,
    uiText: (s) => s,
    toastManager: { add: () => {} },
    reportError: () => {},
  });
  return { render: fn, hooks };
}

const LOCAL_ENV = {
  environmentId: 'env-local',
  label: 'MacBook Pro',
  connection: { phase: 'connected', error: null, traceId: null },
};
const REMOTE_CONNECTED = {
  environmentId: 'env-oci',
  label: 'OCI Server',
  connection: { phase: 'connected', error: null, traceId: null },
};
const REMOTE_OFFLINE = {
  environmentId: 'env-oci',
  label: 'OCI Server',
  connection: { phase: 'offline', error: null, traceId: null },
};

test('useReadyEnvironmentId and useCompanionHost read environments from useEnvironments() object using environmentId', () => {
  const local = loadCompanionHostHooks({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_CONNECTED],
    clientSettings: { theme: 'dark' },
    preparedIds: ['env-local', 'env-oci'],
  });
  assert.equal(local.useReadyEnvironmentId(), 'env-local');
  assert.ok(local.selectorCalls.every((kind) => kind === 'function'), 'expected useClientSettings selector');
  assert.deepEqual(plain(local.useCompanionHost()), {
    primaryEnvironmentId: 'env-local',
    configuredHostId: null,
    resolvedHostId: 'env-local',
    remoteOffline: false,
  });

  const remote = loadCompanionHostHooks({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_CONNECTED],
    clientSettings: { rubatoCompanionHostEnvironmentId: 'env-oci' },
    preparedIds: ['env-local', 'env-oci'],
  });
  assert.equal(remote.useReadyEnvironmentId(), 'env-oci');
  assert.deepEqual(plain(remote.useCompanionHost()), {
    primaryEnvironmentId: 'env-local',
    configuredHostId: 'env-oci',
    resolvedHostId: 'env-oci',
    remoteOffline: false,
  });

  const offline = loadCompanionHostHooks({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_OFFLINE],
    clientSettings: { rubatoCompanionHostEnvironmentId: 'env-oci' },
    preparedIds: ['env-local'],
  });
  assert.equal(offline.useReadyEnvironmentId(), null);
  assert.deepEqual(plain(offline.useCompanionHost()), {
    primaryEnvironmentId: 'env-local',
    configuredHostId: 'env-oci',
    resolvedHostId: null,
    remoteOffline: true,
  });
});

test('switchCompanionHost passes an updater function to persistClientSettingsUpdate and removes the key for primary', async () => {
  const env = loadCompanionHostHooks({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_CONNECTED],
    clientSettings: { theme: 'dark' },
    preparedIds: ['env-local', 'env-oci'],
  });
  await env.switchCompanionHost('env-oci', 'env-local', 'env-local');
  assert.deepEqual(plain(env.getSettings()), { theme: 'dark', rubatoCompanionHostEnvironmentId: 'env-oci' });
  assert.deepEqual(plain(env.saveCalls), [
    ['env-local', { enabled: false }],
    ['env-oci', { enabled: true }],
  ]);
  assert.deepEqual(env.refreshCalls, ['env-oci']);

  await env.switchCompanionHost('env-local', 'env-local', 'env-oci');
  assert.deepEqual(plain(env.getSettings()), { theme: 'dark' });
  assert.equal('rubatoCompanionHostEnvironmentId' in env.getSettings(), false);
});

test('CompanionHostSection builds candidates from environmentId, label, and connection.phase', () => {
  const { render } = loadCompanionHostSection({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_CONNECTED],
    clientSettings: {},
  });
  const result = render();
  assert.deepEqual(plain(result.candidates), [
    { id: 'env-local', label: 'MacBook Pro', connected: true },
    { id: 'env-oci', label: 'OCI Server', connected: true },
  ]);
  assert.equal(result.selectedValue, 'env-local');
  assert.equal(result.remoteOffline, false);

  const localLiteral = loadCompanionHostSection({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_CONNECTED],
    clientSettings: { rubatoCompanionHostEnvironmentId: 'local' },
  });
  assert.equal(localLiteral.render().selectedValue, 'env-local');
  assert.equal(localLiteral.render().remoteOffline, false);

  const offline = loadCompanionHostSection({
    primaryEnvironmentId: 'env-local',
    environments: [LOCAL_ENV, REMOTE_OFFLINE],
    clientSettings: { rubatoCompanionHostEnvironmentId: 'env-oci' },
  });
  assert.equal(offline.render().selectedValue, 'env-oci');
  assert.equal(offline.render().remoteOffline, true);
});
