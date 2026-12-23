import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { companionEnv } from '../../../companion/registry.mjs';
import { activateSettlement, readPresence, settlementRow } from '../../../companion/presentations.mjs';

// Exercise the actual hosted input lifecycle, including its persisted origin metadata.
export async function checkCompanionSettlement({ client, engine, sessionLink, modelSelection }) {
  const env = companionEnv();
  assert.ok(activateSettlement(env, []));
  settlementRow(env, { event: 'open', language: 'ko' });
  await client.detach();
  const { sessionId: to } = await client.create({ cwd: env.RUBATO_COMPANION_HOME, companion: true, companionId: 'segno' });
  await client.attach(to);
  await client.command({ type: 'set_companion_model', modelSelection });
  const session = engine.host.getSessionWorker(to).runtime.session;
  const state = () => settlementRow(env).state;
  const ignore = () => settlementRow(env, { event: 'patch', patch: { consecutiveIgnoredTips: 2 } });
  async function turn(send) {
    const before = session.messages.length;
    await send();
    for (let i = 0; i < 200 && session.messages.length === before; i++) await delay(25);
    await session.waitForIdle();
    assert.ok(session.messages.length > before);
  }
  const prompt = (message, extra) => turn(() => client.command({ type: 'prompt', message, ...extra }));
  const channel = isUser => turn(() => sessionLink.channel({ to, from: { channel: 'telegram', chatId: '1', isUser }, text: 'Hello' }));
  ignore();
  for (const what of ['wake', 'heartbeat', 'greeting']) {
    await turn(() => sessionLink.wake({ to, what, text: 'System wake' }));
    assert.equal(state().firstChatAt, null);
  }
  await turn(() => sessionLink.notice({ to, text: 'Background work finished' }));
  await channel(false);
  await prompt('Resume work', { rubatoOrigin: 'restart' });
  await prompt('Generated input', { rubatoAppText: null });
  assert.equal(state().firstChatAt, null);
  assert.equal(state().consecutiveIgnoredTips, 2);
  await prompt('First direct prompt');
  const first = state().firstChatAt;
  assert.ok(first, 'a bare hosted companion prompt starts the first week');
  assert.equal(first, new Date(readPresence(env).lastUserMessageAt).toISOString());
  assert.equal(state().consecutiveIgnoredTips, 0);
  for (const send of [() => prompt('Second direct prompt'),
    () => prompt('App input', { rubatoOrigin: 'person', rubatoAppText: 'App input' }), () => channel(true)]) {
    ignore();
    await send();
    assert.equal(state().firstChatAt, first);
    assert.equal(state().consecutiveIgnoredTips, 0);
  }
}
