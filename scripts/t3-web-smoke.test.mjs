import assert from 'node:assert/strict';
import test from 'node:test';
import { detectCrashSignals } from './t3-web-smoke.mjs';

test('detectCrashSignals passes on healthy mounted root', () => {
  const reasons = detectCrashSignals({
    bootErrorVisible: false,
    pageErrors: [],
    consoleErrors: ['Failed to load resource: the server responded with a status of 503 ()'],
    bodyText: 'Rubato\nConnect to a server',
    rootMounted: true,
  });
  assert.deepEqual(reasons, []);
});

test('detectCrashSignals catches Korean and English root ErrorBoundary screens', () => {
  const ko = detectCrashSignals({
    bodyText: 'Rubato Code\n문제가 발생했습니다.\nn.filter is not a function\n오류 보고서\nTypeError: n.filter is not a function',
    rootMounted: true,
  });
  assert.ok(ko.length >= 1, 'should flag Korean ErrorBoundary');

  const en = detectCrashSignals({
    bodyText: 'Something went wrong.\nn.filter is not a function\nError report\nTypeError: n.filter is not a function',
    rootMounted: true,
  });
  assert.ok(en.length >= 1, 'should flag English ErrorBoundary');
});

test('detectCrashSignals catches uncaught pageerror and fatal console errors', () => {
  const reasons = detectCrashSignals({
    pageErrors: ['TypeError: n.filter is not a function'],
    consoleErrors: ['The above error occurred in the <Sidebar> component'],
    bodyText: '',
    rootMounted: true,
  });
  assert.equal(reasons.length, 2);
});

test('detectCrashSignals flags stalled Still connecting recovery screen', () => {
  const reasons = detectCrashSignals({
    bodyText: 'Still connecting\nRubato could not confirm this workspace.\nReload',
    rootMounted: true,
  });
  assert.equal(reasons.length, 1);
});

test('a caught exception logged to the console blocks release even without pageerror or an error screen', () => {
  for (const ErrorType of [TypeError, ReferenceError, RangeError, SyntaxError]) {
    const message = String(new ErrorType('settings could not render'));
    assert.deepEqual(detectCrashSignals({ consoleErrors: [message] }), [`Fatal console.error: ${message}`]);
  }
  assert.deepEqual(detectCrashSignals({ consoleErrors: ['NotTypeError: ordinary diagnostic'] }), []);
});
