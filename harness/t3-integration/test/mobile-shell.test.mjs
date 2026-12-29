import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {mobileEdits, mobileOverlays} from '../mobile/index.mjs';
import {resolveRubatoGlyph} from '../overlay/apps/mobile/src/components/rubatoModelGlyph.ts';

test('every Rubato model draws its vendor, never T3\'s OpenAI fallback', () => {
  const models = ['anthropic/claude-opus-5-5', 'xai/grok-4.7', 'google-vertex/gemini-4-argon',
    'opengateway/deepseek/deepseek-v4.1-flash-eco', 'nanogpt/z-ai/glm-5.3-uncensored', 'cursor/kimi-k3', 'unknown/x'];
  for (const model of models)
    assert.notDeepEqual(resolveRubatoGlyph('rubato-pi', model), {kind: 'driver', driver: 'codex'}, model);
  assert.deepEqual(resolveRubatoGlyph('rubato-pi', 'openai-codex/gpt-6.1-sol'), {kind: 'driver', driver: 'codex'});
  assert.deepEqual(resolveRubatoGlyph('claudeAgent', 'xai/grok-4.7'), {kind: 'driver', driver: 'grok'});
  assert.equal(resolveRubatoGlyph('claudeAgent', 'unknown/x'), null);
});

test('the iPhone app cuts T3\'s cloud and carries Rubato\'s name', async () => {
  const config = mobileEdits['apps/mobile/app.config.ts'].map(([, addition]) => addition).join('\n');
  for (const wanted of ['"com.keepitmello.rubato"', 'appleTeamId: "5WGZKZGPQS"', 'enabled: false', 'relay: {},'])
    assert.ok(config.includes(wanted), wanted);
  const replaced = mobileEdits['apps/mobile/app.config.ts'].map(([anchor]) => anchor).join('\n');
  for (const removed of ['u.expo.dev', '@clerk/expo', 'pingdotgg', 'ARK85ZXQ4Z']) assert.ok(replaced.includes(removed), removed);
  for (const relative of mobileOverlays) await readFile(new URL(`../overlay/${relative}`, import.meta.url));
});

// apply.mjs undoes an edit by finding its addition; one already in the pin would be "undone" there.
test('mobile edits anchor once and add only new text at the pin', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  for (const [relative, changes] of Object.entries(mobileEdits)) {
    assert.ok(relative in pin.targets, `${relative} is missing from upstream.json`);
    const original = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:${relative}`], {encoding: 'utf8', maxBuffer: 1 << 28});
    for (const [anchor, addition, mode] of changes) {
      assert.equal(original.split(anchor).length, 2, `${relative}: ${anchor.slice(0, 60)}`);
      assert.ok(!original.includes(mode === 'replace' ? addition : addition + anchor), `${relative}: ${addition.slice(0, 60)}`);
    }
    // In order, as apply.mjs runs them: an earlier edit must not eat a later one's anchor.
    let text = original;
    for (const [anchor, addition, mode] of changes) {
      assert.equal(text.split(anchor).length, 2, `${relative} (in order): ${anchor.slice(0, 60)}`);
      text = mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor);
    }
    for (const [anchor, addition, mode] of [...changes].reverse())
      text = mode === 'replace' ? text.replace(addition, anchor) : text.replace(addition + anchor, anchor);
    assert.equal(text, original, `${relative} undoes to the pin`);
  }
});

test('the phone opens on companions, then threads and usage, with pull requests and issues hidden until shown', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  const edited = (relative) => mobileEdits[relative].reduce(
    (text, [anchor, addition, mode]) => mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor),
    execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:${relative}`], {encoding: 'utf8'}));
  const workspace = 'apps/mobile/src/features/layout/workspace/';
  const order = edited(`${workspace}navigation-tab-order.ts`);
  assert.match(order, /NAVIGATION_TAB_ORDER = \[\n {2}"companions",\n {2}"threads",\n {2}"usage",/);
  assert.match(order, /RUBATO_HIDDEN_TABS: readonly NavigationTab\[\] = \["pullRequests", "issues"\]/);
  // A phone that saved its tabs before gets Usage third once.
  assert.ok(edited('apps/mobile/src/persistence/mobile-preferences.ts').includes('placeUsageTab(preferences)'));
  assert.ok(edited(`${workspace}workspace-tabs-state.ts`).includes('selectedTab: WorkspaceTab = "companions"'));
  // The phone's native sidebar tab bar registers companions alongside threads and uses Rubato symbols.
  const picker = edited('apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift');
  assert.ok(picker.includes('for tab in ["companions", "threads",'));
  assert.ok(picker.includes('"companions": "bubble.left.and.bubble.right"'));
  // So does Android's tab bar, where a tab it does not name falls to Settings' label and gear.
  const bar = edited('apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3WorkspaceNavigationModule.kt');
  assert.match(bar, /"companions" -> "Companions"\n {4}"threads" -> "Threads"/);
  assert.match(bar, /"companions" -> R\.drawable\.rubato_companions\n {6}"threads" -> R\.drawable\.rubato_threads/);
  // Android's workspace renders the Companions pane itself, and Back returns to it.
  const android = edited(`${workspace}WorkspaceRootScreen.android.tsx`);
  assert.match(android, /tab === "companions" \? \(\n\s+<CompanionsPane \/>/);
  assert.match(android, /selectTab\("companions"\)/);
  for (const icon of ['rubato_companions', 'rubato_threads'])
    await readFile(new URL(`../overlay/apps/mobile/modules/t3-native-controls/android/src/main/res/drawable/${icon}.xml`, import.meta.url));
});

test('phone rows place agents summary on the provider logo line (falling back to the title line); group elbows meet', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  const relative = 'apps/mobile/src/features/threads/thread-list-items.tsx';
  const text = mobileEdits[relative].reduce(
    (out, [anchor, addition, mode]) => mode === 'replace' ? out.replace(anchor, addition) : out.replace(anchor, addition + anchor),
    execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:${relative}`], {encoding: 'utf8', maxBuffer: 1 << 28}));
  assert.match(text, /const rubatoSummaryLine = props\.rubatoAgentsSummary/);
  assert.match(text, /line !== titleLine && lines\[line\]\?\.some\(\(token\) => token\.id === "agents"\)/);
  assert.match(text, /line === rubatoSummaryLine/);
  assert.match(text, /rubatoSummaryLine === null && isTitleLine && props\.rubatoAgentsSummary/);
  assert.match(text, /layout=\{grouped \? PHONE_GROUP_ROW : rowLayout\}/);
  assert.match(text, /top: \["projectIcon", "title:truncate", "pullRequest", "agents", "time"\]/);
  assert.match(text, /grouped \? "min-h-\[54px\] justify-center" : "min-h-\[68px\] justify-center"/);
  const rail = text.slice(text.indexOf('function ThreadGroupRail('), text.indexOf('const GROUP_MENU_ACTION_IDS'));
  assert.match(rail, /needsOffscreenAlphaCompositing/);
  assert.match(rail, /props.end \? null : \([\s\S]*?top: 0,\s+bottom: 0,\s+borderLeftWidth: 1/);
  assert.match(rail, /height: "50%",\s+borderLeftWidth: 1,\s+borderBottomWidth: 1,\s+borderBottomLeftRadius: GROUP_RAIL_RADIUS/);
  assert.match(text, /grouped && rowAppearance.swipeContainerStyle[\s\S]*?marginVertical: 0/);
  const home = mobileEdits['apps/mobile/src/features/home/HomeScreen.tsx'].map(([, addition]) => addition).join('\n');
  assert.ok(home.includes('rubatoAgentsSummary={rubatoAgentsSummary}'));
  assert.ok(home.includes('showTrailingDivider={false}'));
  const agents = await readFile(new URL('../overlay/apps/mobile/src/features/rubato-shell/workingAgents.tsx', import.meta.url), 'utf8');
  assert.match(agents, /usePhoneFold\(`companion-open:.*`, false\)/);
  assert.match(agents, /usePhoneFold\(`agents:.*`, false\)/);
  assert.match(agents, /<AgentMarks agents=\{props\.agents\} max=\{props\.slim \? LEAD_MARKS_SHOWN : MARKS_SHOWN\} size=\{14\} \/>/);
  assert.match(agents, /props\.open \? "chevron\.up" : "chevron\.down"/);
  for (const file of ['home/HomeScreen.tsx', 'threads/ThreadNavigationSidebar.tsx']) {
    const screen = mobileEdits[`apps/mobile/src/features/${file}`].map(([, addition]) => addition).join('\n');
    assert.match(screen, /workingFilter=\{workingFilter\}/);
    assert.match(screen, /usePhoneWorkList\(\{/);
    assert.match(screen, /<PhoneCompanionWork/);
  }
});

test('returning to Threads from another tab on iPhone stays on the list with the tab bar visible', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  const nav = mobileEdits['apps/mobile/src/features/layout/workspace/workspace-tab-navigation.ts'].reduce(
    (text, [anchor, addition, mode]) => mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor),
    execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:apps/mobile/src/features/layout/workspace/workspace-tab-navigation.ts`], {encoding: 'utf8'}),
  );
  assert.ok(!nav.includes('returnsToChat'), 'compact iPhone tabs never auto-reopen a dismissed thread');
  assert.match(nav, /options\.columns && \(tab === "threads"/);
  const stack = mobileEdits['apps/mobile/src/native/createV5StackNavigator.ios.tsx'].reduce(
    (text, [anchor, addition, mode]) => mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor),
    execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:apps/mobile/src/native/createV5StackNavigator.ios.tsx`], {encoding: 'utf8'}),
  );
  assert.match(stack, /if \(!tabActive && nativePopSource\.current !== null\) setNativePopSource\(null\)/);
  assert.match(stack, /props\.navigation\.dispatch\(action\);\n\s+\} else \{\n\s+setNativePopSource\(null\);/);
});

test('thread composer uses Rubato live words and dictation strip without upstream pill or editor collision', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  const relative = 'apps/mobile/src/features/threads/ThreadComposer.tsx';
  const edited = mobileEdits[relative].reduce(
    (text, [anchor, addition, mode]) => mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor),
    execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:${relative}`], {encoding: 'utf8'}),
  );
  assert.ok(!edited.includes('ComposerDictationLevelPill'), 'upstream floating level pill must be removed');
  assert.ok(!edited.includes('VoiceWaveform'), 'upstream inline waveform overlay must be removed');
  assert.ok(edited.includes('<RubatoLiveWords\n            visible={showDictationStrip}'), 'live words shown while dictating');
  assert.ok(edited.includes('style={showDictationStrip ? { height: 0, opacity: 0, overflow: "hidden" } : undefined}'), 'draft row collapses while dictating');
  assert.ok(edited.includes('<RubatoDictationStrip\n'), 'Rubato dictation strip renders in place of the toolbar');
  assert.ok(edited.includes('onSend={handleDictationSend}'), 'dictation strip trailing send submits dictated message');
});

test('mobile splash screen centres the rounded glass icon on Ocean light/dark canvas without legacy full-screen stretch', async () => {
  const config = mobileEdits['apps/mobile/app.config.ts'].map(([, addition]) => addition).join('\n');
  assert.ok(config.includes('backgroundColor: "#F5F7F8"'), 'light splash uses Ocean light canvas');
  assert.ok(config.includes('backgroundColor: "#17212B"'), 'dark splash uses Ocean dark canvas');
  assert.ok(config.includes('image: RUBATO_SPLASH_ICON,\n          imageWidth: 120,'), 'iOS splash uses centred rounded icon');
  assert.ok(!config.includes('enableFullScreenImage_legacy'), 'legacy full-screen stretch is removed');
  assert.ok(config.includes('image: RUBATO_ANDROID_SPLASH_ICON,\n                imageWidth: 288,'), 'Android splash uses safe-zone icon under RUBATO_ANDROID');
  const genIcon = await readFile(new URL('../mobile/generate-icon.sh', import.meta.url), 'utf8');
  for (const asset of ['icon.png', 'android-icon.png', 'splash-icon.png', 'android-splash-icon.png', 'android-notification-icon.png']) {
    assert.ok(genIcon.includes(`assets/mobile/${asset}`), `generate-icon.sh copies ${asset}`);
    const bytes = await readFile(new URL(`../assets/mobile/${asset}`, import.meta.url));
    // PNG signature check
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${asset} is a PNG`);
  }
  if (process.env.T3_SOURCE) {
    const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
    const edited = mobileEdits['apps/mobile/app.config.ts'].reduce(
      (text, [anchor, addition, mode]) => mode === 'replace' ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor),
      execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:apps/mobile/app.config.ts`], {encoding: 'utf8'}),
    );
    assert.ok(!edited.includes('enableFullScreenImage_legacy'), 'edited app.config.ts removes legacy full-screen splash');
    assert.ok(!edited.includes('welcome-light.png') && !edited.includes('welcome-dark.png'), 'upstream welcome splash PNGs removed');
  }
});

test('an edit rewinds only for a replacement going to the phone outbox', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  const path = 'apps/mobile/src/state/use-thread-composer-state.ts';
  const original = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:${path}`], {encoding: 'utf8'});
  const composer = mobileEdits[path].reduce((text, [anchor, addition, mode]) =>
    text.replace(anchor, mode === 'replace' ? addition : addition + anchor), original);
  const send = composer.slice(composer.indexOf('const onSendMessage ='));
  const rewind = send.indexOf('await rewindBeforeSend(');
  const enqueue = send.indexOf('const enqueuePromise = enqueueThreadOutboxMessage(');
  assert.ok(rewind > 0 && rewind < enqueue, 'rewind before enqueueing the replacement');
  for (const gate of ['if (contextBlockReason)', 'if (sideChatCommand)', 'if (modelUnavailable) {', 'if (feedbackCommand)', 'if (response === "responded")', 'if (!confirmed) return null;']) {
    const at = send.indexOf(gate);
    assert.ok(at >= 0 && at < rewind, `must not rewind before ${gate}`);
  }
});

test('a resumed phone share stays on its reserved project when a linked checkout is preferred', {skip: !process.env.T3_SOURCE}, async () => {
  const pin = JSON.parse(await readFile(new URL('../upstream.json', import.meta.url), 'utf8'));
  const path = 'apps/mobile/src/features/threads/NewTaskDraftScreen.tsx';
  const source = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin.upstreamCommit}:${path}`], {encoding: 'utf8'});
  const edited = mobileEdits[path].reduce((text, [anchor, addition, mode]) =>
    text.replace(anchor, mode === 'replace' ? addition : addition + anchor), source);
  // Execute the route's binding, not a copy of the condition. A normal draft takes the default;
  // the share importer accepts only the environment AND project stamped on its incoming route.
  const binding = edited.match(/if \(showsDirectProject\) return;\s*(setProject\(directProject,[^;]+;)/)?.[1];
  assert.ok(binding, 'route-to-draft binding');
  const applyRoute = new Function('props', 'directProject', 'setProject', binding);
  const reserved = { environmentId: 'mac', id: 'local' };
  const preferred = { environmentId: 'linux', id: 'remote' };
  for (const [shareId, expected] of [[undefined, preferred], ['pending-share', reserved]]) {
    let target;
    applyRoute({ incomingShareId: shareId }, reserved, (project, _group, exact) => {
      target = exact ? project : preferred;
    });
    assert.deepEqual(target, expected);
  }
});
