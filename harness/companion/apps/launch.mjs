import { randomUUID } from 'node:crypto';
import { readState } from '../companion.mjs';
import { DEFAULT_COMPANION_ID } from '../registry.mjs';
import { SAID_KIND } from '../../t3-integration/src/said-echo.mjs';

const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

/**
 * Publish an app card through T3's reply writer, rather than starting another
 * companion turn or sending the marker to a connected messenger.
 * The host publisher verifies the session is this companion's and awaits the
 * room projection write. Its item uses the reply writer's rubato-said envelope.
 */
export async function launchApp(env, app, publish) {
  if (typeof app?.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(app.id))
    throw fail('The app card needs a valid app ID.', 400, 'invalid-app-id');
  const { sessionId } = readState(env);
  if (!sessionId) {
    throw fail('Open the companion room in Rubato before sending an app card.', 404, 'room-not-found');
  }
  if (typeof publish !== 'function') {
    throw fail('The Rubato companion room writer is not running.', 503, 'room-writer-unavailable');
  }
  const companionId = env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID;
  const id = `rubato-app-launch:${randomUUID()}`;
  const item = {
    id,
    role: 'user', // The reply writer projects SAID_KIND as assistant.
    ownRun: true,
    text: `[[rubato-app:${app.id}]]`,
    createdAt: new Date().toISOString(),
    context: { version: 1, records: [{
      version: 1, contextId: SAID_KIND, kind: SAID_KIND, label: env.RUBATO_COMPANION_TITLE || 'Companion',
      payload: { v: 1, toolCallId: id },
    }] },
  };
  await publish({ companionId, sessionId, item });
  return { messageId: id };
}
