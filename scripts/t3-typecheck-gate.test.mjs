import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDiagnostics, DEFAULT_PROJECTS, parseTypeScriptDiagnostics } from './t3-typecheck-gate.mjs';

test('parseTypeScriptDiagnostics parses single-line and multi-line tsgo diagnostics', () => {
  const output = [
    "packages/client-runtime/src/connection/routes.ts(287,10): error TS2871: This expression is always nullish.",
    "packages/client-runtime/src/state/rubatoCompanionHost.ts(29,31): error TS2339: Property 'includes' does not exist on type 'readonly string[] | ReadonlySet<string>'.",
    "  Property 'includes' does not exist on type 'ReadonlySet<string>'.",
    "apps/web/src/state/rubatoCompanion.ts(530,22): error TS2339: Property 'filter' does not exist on type '{ isReady: boolean; environments: EnvironmentPresentation[]; }'.",
  ].join('\n');

  const parsed = parseTypeScriptDiagnostics(output);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].file, 'packages/client-runtime/src/connection/routes.ts');
  assert.equal(parsed[0].code, 'TS2871');
  assert.equal(parsed[1].rawLines.length, 2);
  assert.equal(parsed[2].file, 'apps/web/src/state/rubatoCompanion.ts');
  assert.equal(parsed[2].line, 530);
});

test('classifyDiagnostics blocks apps/web and overlay files while ignoring untouched upstream packages', () => {
  const diagnostics = parseTypeScriptDiagnostics([
    "packages/client-runtime/src/connection/routes.ts(287,10): error TS2871: This expression is always nullish.",
    "packages/client-runtime/src/state/rubatoCompanionHost.ts(29,31): error TS2339: Property 'includes' does not exist.",
    "apps/web/src/state/rubatoCompanion.ts(530,22): error TS2339: Property 'filter' does not exist.",
  ].join('\n'));

  const owned = new Set(['packages/client-runtime/src/state/rubatoCompanionHost.ts']);
  const { blocking, ignoredUpstream } = classifyDiagnostics(diagnostics, owned);

  assert.deepEqual(
    blocking.map((d) => d.file),
    [
      'packages/client-runtime/src/state/rubatoCompanionHost.ts',
      'apps/web/src/state/rubatoCompanion.ts',
    ],
  );
  assert.deepEqual(
    ignoredUpstream.map((d) => d.file),
    ['packages/client-runtime/src/connection/routes.ts'],
  );
});

test('classifyDiagnostics respects project strictPrefixes for server vs desktop projects', () => {
  const diagnostics = parseTypeScriptDiagnostics([
    "apps/server/src/workflows/WorkflowStore.ts(1197,13): error TS2769: No overload matches this call.",
    "packages/provider-pi/src/server/adapter.ts(2724,66): error TS2448: Block-scoped variable 'state' used before its declaration.",
  ].join('\n'));

  const owned = new Set(['packages/provider-pi/src/server/adapter.ts']);
  const { blocking, ignoredUpstream } = classifyDiagnostics(diagnostics, owned, []);

  assert.deepEqual(blocking.map((d) => d.file), ['packages/provider-pi/src/server/adapter.ts']);
  assert.deepEqual(ignoredUpstream.map((d) => d.file), ['apps/server/src/workflows/WorkflowStore.ts']);
});

test('DEFAULT_PROJECTS includes mobile with strict apps/mobile/ enforcement', () => {
  const mobile = DEFAULT_PROJECTS.find((project) => project.name === 'mobile');
  assert.ok(mobile, 'mobile project missing from DEFAULT_PROJECTS');
  assert.equal(mobile.tsconfig, 'apps/mobile/tsconfig.json');
  assert.deepEqual(mobile.strictPrefixes, ['apps/mobile/']);

  const diagnostics = parseTypeScriptDiagnostics([
    "apps/mobile/src/features/rubato-memory/SettingsRubatoMemoryRouteScreen.tsx(426,11): error TS2322: Type 'Element | null' is not assignable.",
    "packages/client-runtime/src/connection/routes.ts(287,10): error TS2871: This expression is always nullish.",
  ].join('\n'));
  const { blocking, ignoredUpstream } = classifyDiagnostics(diagnostics, new Set(), mobile.strictPrefixes);
  assert.deepEqual(
    blocking.map((d) => d.file),
    ['apps/mobile/src/features/rubato-memory/SettingsRubatoMemoryRouteScreen.tsx'],
  );
  assert.deepEqual(
    ignoredUpstream.map((d) => d.file),
    ['packages/client-runtime/src/connection/routes.ts'],
  );
});
