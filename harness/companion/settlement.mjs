// A single row in room.sqlite, updated in the same transaction as the message it describes.
import { localDate } from './home.mjs';

const topics = ['style', 'delegation', 'memory', 'rhythm', 'reach', 'models'];
const day = at => Date.parse(localDate(at)) / 86_400_000; // Calendar days, including DST changes.
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function patchState(state, patch) {
  if (!object(patch)) throw new TypeError('Expected a settlement patch.');
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'topics' && object(value)) {
      for (const [topic, status] of Object.entries(value)) {
        if (!topics.includes(topic) || !['open', 'discovered', 'declined'].includes(status)) throw new TypeError('Invalid settlement topic.');
        state.topics[topic] = status;
      }
    } else if (key === 'firstGreetingDelivered' && typeof value === 'boolean') state[key] ||= value;
    else if (key === 'guideOptOut' && typeof value === 'boolean') state[key] = value;
    else if (key === 'consecutiveIgnoredTips' && Number.isSafeInteger(value) && value >= 0) state[key] = value;
    else if (key === 'lastTipDate' && (value === null || date(value))) state[key] = value;
    else if (key !== 'graduate' || value !== true) throw new TypeError(`Invalid or read-only settlement field: ${key}`);
  }
}

export function updateSettlement(db, { at = Date.now(), event, patch, language } = {}) {
  if (event === 'activate') {
    const initial = { activatedAt: new Date(at).toISOString(), firstChatAt: null, firstGreetingDelivered: false,
      topics: Object.fromEntries(topics.map(key => [key, 'open'])), lastTipDate: null, consecutiveIgnoredTips: 0,
      guideOptOut: false, graduatedAt: null };
    db.exec('CREATE TABLE IF NOT EXISTS settlement (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL)');
    db.prepare('INSERT OR IGNORE INTO settlement VALUES (1, ?)').run(JSON.stringify({ state: initial }));
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settlement'").get()) return;
  const { data } = db.prepare('SELECT data FROM settlement WHERE id=1').get();
  const row = JSON.parse(data);
  const { state } = row;
  if (state.graduatedAt) return;
  const wasDelivered = state.firstGreetingDelivered;
  if (row.pendingTip && row.pendingTip < localDate(at)) {
    state.consecutiveIgnoredTips++;
    delete row.pendingTip;
  }
  if (event === 'open' && !state.firstChatAt && !state.firstGreetingDelivered && !row.opened) {
    row.opened = true;
    row.language = language === 'ko' ? 'ko' : 'en';
  }
  if (event === 'user') {
    state.firstChatAt ??= new Date(at).toISOString();
    state.consecutiveIgnoredTips = 0;
    delete row.pendingTip;
  }
  if (event === 'reply' || event === 'tip') {
    if (state.firstChatAt || row.opened) state.firstGreetingDelivered = true;
    if (event === 'tip') row.pendingTip = state.lastTipDate = localDate(at);
  }
  if (event === 'patch') patchState(state, patch);
  if (!wasDelivered && state.firstGreetingDelivered) state.firstGreetingDeliveredAt = new Date(at).toISOString();
  if (state.guideOptOut || patch?.graduate || !Object.values(state.topics).includes('open') ||
      (state.firstChatAt && day(at) - day(state.firstChatAt) >= 7)) state.graduatedAt = new Date(at).toISOString();
  const next = JSON.stringify(row);
  if (data !== next) db.prepare('UPDATE settlement SET data=? WHERE id=1').run(next);
  return row;
}
