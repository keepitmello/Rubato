// Adding, shaping and picturing a companion from the app (intent companion-manage): the app makes a
// home and registers it, the new companion's first meeting fills its profile, the companion proposes
// rewrites of its own pieces that only the person's "apply" saves, and either device sets its picture.
//
//   create        home under the registry's folder (registry appHomesDir), seeded from the nameless
//                 new-companion pieces (harness/prompts/companion/new), registered with madeInApp
//   onboarding    profile.json facts set one by one in the conversation; finish settles the name
//                 into the registry and leaves what waits in the resident memory
//   proposals     appDataDir/proposals/<id>.json: one review with individually selectable excerpts, or a picture;
//                 nothing is written to a piece until applyProposal, and a declined one writes nothing
//   picture       companion.mjs appDataDir: outside every home, so a companion's records stay untouched
//
// Everything here takes a companion's scoped environment (registry companionEnv), like companion.mjs.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CARD_KEYS, CARD_LIMIT, FACT_LIMIT, ONBOARDING_CORE, ONBOARDING_ITEMS, PICTURE_TYPES, PIECES, PIECE_LIMIT,
  basePiecePath, commitFileOps, companionPaths, defaultPiecePath, defaultTextHash, iconSourcePicture, memoryPiecePath, notesForPiece,
  onboardingActive, personalPiecePath, pictureDir, pictureFile, planResolveUpdate, readDefaultUpdateNotes, readPieces, readProfile,
  readUpdatesState, seedPromptPieces, updatesStatePath, withPromptLock, writePiece, writeProfile, writeSettings } from './companion.mjs';
import { SvgRefused, sanitizeSvg } from './line-icon/line-icon.mjs';
import { DEFAULT_COMPANION_ID, appHomesDir, companionEnv, newCompanionId, registerCompanion, retitleCompanion, unregisterCompanion, usesProductTexts, validModelSelection } from './registry.mjs';

export class ManageError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'ManageError'; this.code = code; this.status = status; }
}

/** The registry title of a companion that has no name yet; the apps show their own words for it. */
export const UNNAMED_TITLE = 'New companion';

/**
 * Makes a new companion: its home, its own copy of the nameless pieces, an open first meeting and
 * the switch on, then its registry entry. The engine picks the entry up and opens its conversation.
 * A home that could not be registered is removed again, so a failed create leaves nothing behind.
 * `modelSelection` (`{ instanceId, model }`, optional) is the model chosen in the Add flow; it rides in
 * the registry entry itself, so it is there before the control tower first runs (registry
 * companionModelSelection). An invalid one refuses the create; it is never dropped.
 */
export function createCompanion({ env = process.env, defaultsDir, now = Date.now, id = newCompanionId(env), modelSelection } = {}) {
  if (!defaultsDir) throw new TypeError('creating a companion needs the folder the default pieces live in');
  let chosen;
  if (modelSelection !== undefined && modelSelection !== null) {
    try { chosen = validModelSelection(modelSelection); }
    catch (error) { throw new ManageError('invalid', error.message); }
  }
  const home = path.join(appHomesDir(env), id);
  if (existsSync(home)) throw new ManageError('exists', 'A folder for that companion already exists', 409);
  const entry = { id, title: UNNAMED_TITLE, home, memoryAgent: id, madeInApp: true, createdAt: new Date(now()).toISOString(),
    ...(chosen ? { modelSelection: chosen } : {}) };
  // The scoped environment the registry would give it, before the entry exists.
  const scoped = { ...env, RUBATO_COMPANION_ID: id, RUBATO_COMPANION_HOME: home, RUBATO_COMPANION_MADE_IN_APP: '1',
    RUBATO_COMPANION_PROMPT_FILES: '{}', RUBATO_COMPANION_LAYOUT: '{}' };
  mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    seedPromptPieces({ defaultsDir, env: scoped });
    writeProfile({ facts: {}, deferred: [], onboarding: { startedAt: entry.createdAt } }, scoped);
    writeSettings({ enabled: true }, scoped);
    registerCompanion(entry, env);
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
  return { id, home, env: companionEnv(id, env) };
}

function cleanupDeletedCompanionFiles({ removed, scopedBefore, env }) {
  let removedHome = false;
  if (removed.madeInApp === true && typeof removed.home === 'string' && removed.home.trim()) {
    const base = path.resolve(appHomesDir(env));
    const target = path.resolve(removed.home);
    const rel = path.relative(base, target);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      rmSync(target, { recursive: true, force: true });
      removedHome = true;
    }
  }
  if (scopedBefore) {
    try {
      const pics = pictureDir(scopedBefore);
      if (pics && existsSync(pics)) rmSync(pics, { recursive: true, force: true });
    } catch {}
  }
  return removedHome;
}

function unregisterForDeletion({ id, env }) {
  if (typeof id !== 'string' || !id.trim()) throw new ManageError('invalid', 'Companion id is required.');
  if (id === DEFAULT_COMPANION_ID) throw new ManageError('forbidden', 'The default companion cannot be deleted.', 400);
  let scopedBefore = null;
  try { scopedBefore = companionEnv(id, env); } catch {}
  let removed;
  try { removed = unregisterCompanion(id, env); }
  catch (error) { throw new ManageError('invalid', error.message, 400); }
  return { removed, scopedBefore };
}

/**
 * Removes a companion from the registry. App-made homes strictly inside `appHomesDir` are deleted
 * along with their app picture cache; hand-registered external homes are left untouched on disk.
 */
export function deleteCompanion({ id, env = process.env } = {}) {
  const { removed, scopedBefore } = unregisterForDeletion({ id, env });
  const removedHome = cleanupDeletedCompanionFiles({ removed, scopedBefore, env });
  return { id, removedHome };
}

/**
 * Unregisters a companion, waits for any running engine resident services to stop cleanly, and
 * only then deletes an app-made home directory (external homes are never touched).
 */
export async function removeCompanion({ id, env = process.env, stopServices } = {}) {
  const { removed, scopedBefore } = unregisterForDeletion({ id, env });
  if (typeof stopServices === 'function') await stopServices(id);
  const removedHome = cleanupDeletedCompanionFiles({ removed, scopedBefore, env });
  return { id, removedHome };
}

/** The first meeting's chips: each item set, open or put off for later; null once it is over (or never was). */
export function onboardingView(profile) {
  if (!onboardingActive(profile)) return null;
  return { items: ONBOARDING_ITEMS.map((key) => profile.facts[key] ? { key, state: 'set', value: profile.facts[key] }
    : { key, state: profile.deferred.includes(key) ? 'deferred' : 'open' }) };
}

/** What the person reads under a companion's name: how it calls them, and since when it is with them. */
export function profileView(profile, { createdAt, home } = {}) {
  let since = typeof createdAt === 'string' ? createdAt : null;
  if (!since && home) try { since = statSync(home).birthtime.toISOString(); } catch { since = null; }
  return { callsUser: profile.facts.callsUser ?? null, since };
}

const DEFERRED_LABEL = Object.freeze({ look: 'My appearance', speech: 'My voice', closeness: 'How close we are',
  name: 'My name', callsUser: 'What I call the user', work: 'What the user does', relationship: 'Our relationship' });

/**
 * One change to the first meeting: `set` facts as the person said them, `defer` items for later,
 * `finish` when the four core items are set. Finishing settles the name into the registry and
 * writes what waits into the resident memory, so living fills it in later. `retitle` renames the
 * conversation (session link).
 */
export function changeOnboarding(change, { env = process.env, defaultsDir, now = Date.now } = {}) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) throw new ManageError('invalid', 'onboarding needs { set?, defer?, finish? }');
  const unknown = Object.keys(change).filter((key) => !['set', 'defer', 'finish'].includes(key));
  if (unknown.length) throw new ManageError('invalid', `Not part of the first meeting: ${unknown.join(', ')}`);
  const profile = readProfile(env);
  if (!profile.onboarding && (env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID) === DEFAULT_COMPANION_ID &&
      Object.keys(change).length === 1 && change.set && Object.keys(change.set).length === 1 && typeof change.set.name === 'string') {
    const name = change.set.name.trim();
    if (!name || name.length > 120 || /[\x00-\x1f]/.test(name)) throw new ManageError('invalid', 'A name is one line of 1 to 120 characters');
    const next = writeProfile({ ...profile, facts: { ...profile.facts, name } }, env);
    return { profile: next, onboarding: null, title: name, finished: false };
  }
  if (!profile.onboarding) throw new ManageError('invalid', 'Only a companion made in the app has a first meeting');
  const facts = { ...profile.facts };
  let deferred = [...profile.deferred];
  if (change.set !== undefined) {
    if (!change.set || typeof change.set !== 'object' || Array.isArray(change.set)) throw new ManageError('invalid', 'set is { key: value }');
    for (const [key, value] of Object.entries(change.set)) {
      if (!ONBOARDING_ITEMS.includes(key)) throw new ManageError('invalid', `set takes ${ONBOARDING_ITEMS.join(', ')}`);
      if (typeof value !== 'string' || !value.trim() || value.trim().length > FACT_LIMIT)
        throw new ManageError('invalid', `${key} is 1 to ${FACT_LIMIT} characters`);
      facts[key] = value.trim();
      deferred = deferred.filter((item) => item !== key);
    }
  }
  if (change.defer !== undefined) {
    if (!Array.isArray(change.defer) || change.defer.some((key) => !ONBOARDING_ITEMS.includes(key)))
      throw new ManageError('invalid', `defer lists keys of ${ONBOARDING_ITEMS.join(', ')}`);
    const core = change.defer.filter((key) => ONBOARDING_CORE.includes(key));
    if (core.length) throw new ManageError('invalid', `${core.join(', ')} cannot wait: the first meeting settles it`);
    deferred = [...new Set([...deferred, ...change.defer.filter((key) => !facts[key])])];
  }
  if (change.finish !== undefined && change.finish !== true) throw new ManageError('invalid', 'finish is true');
  const finishing = change.finish === true && !profile.onboarding.finishedAt;
  if (finishing) {
    const missing = ONBOARDING_CORE.filter((key) => !facts[key]);
    if (missing.length) throw new ManageError('invalid', `Still to settle before finishing: ${missing.join(', ')}`);
  }
  const onboarding = finishing ? { ...profile.onboarding, finishedAt: new Date(now()).toISOString() } : profile.onboarding;
  const next = writeProfile({ ...profile, facts, deferred, onboarding }, env);
  let title;
  const nameChanged = facts.name && facts.name !== profile.facts.name;
  if (finishing || (nameChanged && onboarding.finishedAt)) title = retitleCompanion(env.RUBATO_COMPANION_ID, facts.name, env).title;
  if (finishing) leaveDeferredInMemory(next.deferred.concat(ONBOARDING_ITEMS.filter((key) => !facts[key] && !next.deferred.includes(key))), { env, defaultsDir });
  return { profile: next, onboarding: onboardingView(next), finished: finishing, ...(title ? { title } : {}) };
}

/** The first meeting's open ends, as one short section of the resident memory the dream keeps from then on. */
function leaveDeferredInMemory(keys, { env, defaultsDir }) {
  if (!keys.length) return;
  const file = memoryPiecePath(env);
  let text;
  try { text = readFileSync(file, 'utf8').trimEnd(); }
  catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    text = defaultsDir ? readFileSync(path.join(defaultsDir, 'memory.pi.md'), 'utf8').trimEnd() : '';
  }
  const lines = keys.map((key) => `- ${DEFERRED_LABEL[key]}: We left this open at our first meeting. Decide together as we go.`);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${text}\n\n## Things to decide together later\n\n${lines.join('\n')}\n`, { mode: 0o600 });
}

/** The two readable cards, written by the companion itself; each row a short line in the person's language. */
export function writeCards(cards, { env = process.env, now = Date.now } = {}) {
  if (!cards || typeof cards !== 'object' || Array.isArray(cards)) throw new ManageError('invalid', 'summary is { who?, me? }');
  const unknown = Object.keys(cards).filter((key) => !(key in CARD_KEYS));
  if (unknown.length) throw new ManageError('invalid', `summary takes who and me, not ${unknown.join(', ')}`);
  const profile = readProfile(env);
  const next = { ...(profile.cards ?? {}) };
  for (const [card, rows] of Object.entries(cards)) {
    if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new ManageError('invalid', `${card} is { ${CARD_KEYS[card].join(', ')} }`);
    const bad = Object.keys(rows).filter((key) => !CARD_KEYS[card].includes(key));
    if (bad.length) throw new ManageError('invalid', `${card} takes ${CARD_KEYS[card].join(', ')}`);
    for (const [key, value] of Object.entries(rows))
      if (typeof value !== 'string' || value.trim().length > CARD_LIMIT) throw new ManageError('invalid', `${card}.${key} is text of at most ${CARD_LIMIT} characters`);
    next[card] = Object.fromEntries(Object.entries({ ...next[card], ...rows }).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()]));
  }
  next.updatedAt = new Date(now()).toISOString();
  return writeProfile({ ...profile, cards: next }, env).cards;
}

/** The cards as the apps draw them: rows in their fixed order, null for a card not written yet. */
export function cardsView(profile) {
  const card = (name) => {
    const rows = CARD_KEYS[name].filter((key) => profile.cards?.[name]?.[key]).map((key) => ({ key, text: profile.cards[name][key] }));
    return rows.length ? { rows } : null;
  };
  return { who: card('who'), me: card('me'), updatedAt: profile.cards?.updatedAt ?? null };
}

// ---- pictures -------------------------------------------------------------------------------

export const PICTURE_LIMIT = 2 * 1024 * 1024;
/** A picture the companion drew may be larger than an upload from a phone; it is kept as drawn. */
export const DRAWN_PICTURE_LIMIT = 12 * 1024 * 1024;

/** The image type the bytes really are, or undefined. */
export function sniffImage(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return undefined;
}

function storePicture(bytes, env, slot = 'avatar') {
  const mime = sniffImage(bytes);
  if (!mime) throw new ManageError('invalid', 'The picture must be a JPEG, PNG or WebP image');
  const dir = pictureDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${slot}.${PICTURE_TYPES[mime]}`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, bytes, { mode: 0o600 });
  renameSync(temporary, file);
  for (const ext of Object.values(PICTURE_TYPES)) if (ext !== PICTURE_TYPES[mime]) rmSync(path.join(dir, `${slot}.${ext}`), { force: true });
  if (slot === 'icon') clearIconSvg(env);
  return file;
}

// ---- the sidebar icon's SVG -------------------------------------------------------------------
// An icon may be an SVG line drawing (line-icon/): one the person chose, or one Rubato drew from the
// companion's picture. icon-auto.json marks the drawn one and the picture it was drawn from, so a new
// picture redraws it, and an icon the person chose is never drawn over.

const iconAutoFile = (env) => path.join(pictureDir(env), 'icon-auto.json');

function clearIconSvg(env) {
  rmSync(path.join(pictureDir(env), 'icon.svg'), { force: true });
  rmSync(iconAutoFile(env), { force: true });
}

function storeIconSvg(text, env, { source } = {}) {
  let svg;
  try { svg = sanitizeSvg(text); }
  catch (error) { if (error instanceof SvgRefused) throw new ManageError('invalid', error.message); throw error; }
  const dir = pictureDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'icon.svg');
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, svg, { mode: 0o600 });
  renameSync(temporary, file);
  for (const ext of Object.values(PICTURE_TYPES)) rmSync(path.join(dir, `icon.${ext}`), { force: true });
  if (source) writeFileSync(iconAutoFile(env), JSON.stringify({ source }) + '\n', { mode: 0o600 });
  else rmSync(iconAutoFile(env), { force: true });
  return file;
}

/** Which picture, as `<file>:<mtime>`, a line icon would be drawn from now; null when there is none. */
export function iconSourceKey(env = process.env) {
  const picture = iconSourcePicture(env);
  return picture ? `${picture}:${Math.round(statSync(picture).mtimeMs)}` : null;
}

/**
 * The sidebar icon now: `chosen` when the person set one (upload or an applied card), `drawn` with the
 * picture key it came from when Rubato drew it, `none` otherwise.
 */
export function iconState(env = process.env) {
  if (!pictureFile(env, 'icon')) return { kind: 'none' };
  try { return { kind: 'drawn', source: JSON.parse(readFileSync(iconAutoFile(env), 'utf8')).source ?? null }; }
  catch { return { kind: 'chosen' }; }
}

/**
 * A line icon Rubato drew from `source` (iconSourceKey): stored at once while the icon is drawn or
 * unset, so the default follows the picture; put in front of the person as a card when they chose
 * their own. Gives `{ stored: file }` or `{ proposal }`.
 */
export function saveDrawnIcon(svgText, { env = process.env, source, now = Date.now } = {}) {
  if (iconState(env).kind !== 'chosen') return { stored: storeIconSvg(svgText, env, { source: source ?? iconSourceKey(env) ?? 'unknown' }) };
  const file = path.join(companionPaths(env).proposals, `drawn-icon-${randomUUID()}.svg`);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, svgText, { mode: 0o600 });
  try { return { proposal: propose({ target: 'icon', image: file, label: 'Sidebar icon' }, { env, now }) }; }
  finally { rmSync(file, { force: true }); }
}

/**
 * Sets (or with null clears) the picture from an uploaded data URL. Only the picture folder is written.
 * The icon also takes an SVG (`data:image/svg+xml;base64,…` or `;utf8,…`), kept as the vector it is.
 */
export function setPicture(image, { env = process.env, slot = 'avatar' } = {}) {
  if (slot !== 'avatar' && slot !== 'icon') throw new ManageError('invalid', 'Unknown picture slot');
  if (image === null) {
    for (const ext of Object.values(PICTURE_TYPES)) rmSync(path.join(pictureDir(env), `${slot}.${ext}`), { force: true });
    if (slot === 'icon') clearIconSvg(env);
    return null;
  }
  const svg = slot === 'icon' && typeof image === 'string' && /^data:image\/svg\+xml((?:;(?!base64)[\w=.-]+)*)(;base64)?,([\s\S]*)$/.exec(image);
  if (svg) {
    let text;
    try { text = svg[2] ? Buffer.from(svg[3], 'base64').toString('utf8') : decodeURIComponent(svg[3]); }
    catch { throw new ManageError('invalid', 'The SVG data URL could not be read'); }
    return storeIconSvg(text, env);
  }
  const match = typeof image === 'string' && /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(image);
  if (!match) throw new ManageError('invalid', slot === 'icon'
    ? 'image is a data URL of an SVG, JPEG, PNG or WebP icon, or null'
    : 'image is a data URL of a JPEG, PNG or WebP picture, or null');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > PICTURE_LIMIT) throw new ManageError('too-large', `A picture holds at most ${PICTURE_LIMIT / 1024 / 1024} MB`, 413);
  return storePicture(bytes, env, slot);
}

// ---- proposals ------------------------------------------------------------------------------

const LABEL_LIMIT = 120;
const SUMMARY_LIMIT = 400;
const UPDATE_ID_LIMIT = 120;
const MAX_UPDATE_IDS = 32;
const KEEP_PROPOSALS = 50;
const STATUSES = new Set(['open', 'applied', 'declined', 'superseded', 'stale']);

const proposalFile = (env, id) => path.join(companionPaths(env).proposals, `${id}.json`);
const editProposals = withPromptLock;

function readProposal(env, id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new ManageError('invalid', 'proposalId is missing');
  try { return JSON.parse(readFileSync(proposalFile(env, id), 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') throw new ManageError('not-found', 'No such proposal', 404); throw error; }
}

function saveProposal(env, proposal) {
  const file = proposalFile(env, proposal.id);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(proposal, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
  return proposal;
}

/** Every proposal, oldest first; beyond the newest fifty, closed ones are dropped. */
export function listProposals({ env = process.env } = {}) {
  const dir = companionPaths(env).proposals;
  let names;
  try { names = readdirSync(dir).filter((name) => name.endsWith('.json')); }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
  const all = names.flatMap((name) => { try { return [JSON.parse(readFileSync(path.join(dir, name), 'utf8'))]; } catch { return []; } })
    .filter((item) => STATUSES.has(item?.status)).sort((a, b) => a.createdAt - b.createdAt);
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_PROPOSALS)).filter((item) => item.status !== 'open')) {
    rmSync(proposalFile(env, old.id), { force: true });
    if (old.image) rmSync(path.join(dir, old.image), { force: true });
  }
  return all.filter((item, index) => item.status === 'open' || index >= all.length - KEEP_PROPOSALS);
}

/** Include picture files as well as cards, without opening either on a poll hit. */
export function proposalRevision({ env = process.env, waking, includeClosedImages }) {
  const dir = companionPaths(env).proposals;
  const hash = createHash('sha256').update(JSON.stringify([dir, waking, includeClosedImages]));
  let names;
  try { names = readdirSync(dir); }
  catch (error) { if (error.code !== 'ENOENT') throw error; names = []; }
  for (const name of names.sort()) {
    const info = statSync(path.join(dir, name), { throwIfNoEntry: false });
    if (info) hash.update(JSON.stringify([name, info.mtimeMs, info.size, info.ino]));
  }
  return hash.digest('base64url');
}

const pictureUrls = new Map();
function pictureUrl(file) {
  const { mtimeMs, size } = statSync(file);
  const cached = pictureUrls.get(file);
  pictureUrls.delete(file);
  if (cached?.mtimeMs === mtimeMs && cached.size === size) {
    pictureUrls.set(file, cached);
    return cached.url;
  }
  const bytes = readFileSync(file);
  const url = `data:${file.endsWith('.svg') ? 'image/svg+xml' : sniffImage(bytes)};base64,${bytes.toString('base64')}`;
  pictureUrls.set(file, { mtimeMs, size, url });
  if (pictureUrls.size > 32) pictureUrls.delete(pictureUrls.keys().next().value);
  return url;
}

/** A proposal as the apps draw it: a picture as a data URL instead of its file name. */
export function proposalView(proposal, { env = process.env, includeClosedImages = true } = {}) {
  const { image, reviewId, ...rest } = proposal;
  if (!image) return rest;
  if (!includeClosedImages && proposal.status !== 'open') return { ...rest, image: null };
  try {
    return { ...rest, image: { url: pictureUrl(path.join(companionPaths(env).proposals, image)) } };
  } catch { return { ...rest, image: null }; }
}

/** The text a piece has now: the person's own version, else the default it follows. */
function currentPieceText(id, { env, defaultsDir }) {
  const piece = readPieces({ defaultsDir, env }).find((item) => item.id === id);
  if (!piece) throw new ManageError('invalid', `No prompt piece is called ${id}`);
  if (!piece.editable) throw new ManageError('invalid', `The ${id} piece follows Rubato and has no personal version`);
  return piece.personalText ?? piece.defaultText;
}

function title(request) {
  const label = typeof request?.label === 'string' ? request.label.trim() : '';
  if (!label || label.length > LABEL_LIMIT) throw new ManageError('invalid', `label is 1 to ${LABEL_LIMIT} characters, in the user's words`);
  return label;
}

function span(text, item) {
  if (item.before === '') {
    if (text.trim() !== '') {
      throw new ManageError('invalid', 'before is empty, but the piece is not empty: read it with show and copy the excerpt exactly');
    }
    return { start: 0, end: 0, item };
  }
  const start = text.indexOf(item.before);
  if (start < 0) throw new ManageError('invalid', 'before is not in the piece as it is now: read it with show and copy the excerpt exactly');
  if (text.indexOf(item.before, start + 1) !== -1) throw new ManageError('invalid', 'before appears more than once: take a longer excerpt so it is found exactly once');
  return { start, end: start + item.before.length, item };
}

// Compute every offset before substituting anything. A replacement can itself contain
// another item's original text, and one deletion can make room for another insertion.
function rewrite(text, items) {
  const spans = items.map(item => span(text, item)).sort((a, b) => a.start - b.start);
  if (spans.length > 1 && spans.some((next) => next.item.before === '')) {
    throw new ManageError('invalid', 'Proposed excerpts overlap; combine them or use disjoint excerpts');
  }
  let end = 0;
  let result = '';
  for (const next of spans) {
    if (next.start < end) throw new ManageError('invalid', 'Proposed excerpts overlap; combine them or use disjoint excerpts');
    result += text.slice(end, next.start) + next.item.after;
    end = next.end;
  }
  result += text.slice(end);
  if (result.length > PIECE_LIMIT) throw new ManageError('invalid', `A piece holds at most ${PIECE_LIMIT} characters`);
  return result;
}

function defaultHashFor(defaultsDir, piece, env) {
  if (!defaultsDir || !usesProductTexts(env)) return undefined;
  const file = defaultPiecePath(defaultsDir, piece, env);
  if (!existsSync(file)) return undefined;
  return defaultTextHash(readFileSync(file, 'utf8'));
}

function proposeText(request, { env, defaultsDir, now, reviewId }) {
  const input = request.items === undefined ? [request] : request.items;
  if (!Array.isArray(input) || !input.length) throw new ManageError('invalid', 'items needs at least one edit');
  const notes = defaultsDir && usesProductTexts(env) ? readDefaultUpdateNotes(defaultsDir) : { pieces: {} };
  const incoming = input.map(item => {
    const label = title(item);
    const { piece, before, after, mode, summary, updateIds, resetCompanion } = item;
    if (!PIECES.some(value => value.id === piece)) throw new ManageError('invalid', `piece is one of ${PIECES.map(value => value.id).join(', ')}`);
    if (typeof before !== 'string') throw new ManageError('invalid', 'before is the exact excerpt of the piece being rewritten');
    if (!before.trim() && before !== '') throw new ManageError('invalid', 'before is the exact excerpt of the piece being rewritten');
    if (typeof after !== 'string' || before === after) throw new ManageError('invalid', 'after must be a different string');
    if (before === '' && !after.trim()) throw new ManageError('invalid', 'after must be non-empty when creating a piece');
    if (mode !== undefined && mode !== 'patch' && mode !== 'rewrite') {
      throw new ManageError('invalid', "mode is 'patch' or 'rewrite'");
    }
    let cleanSummary;
    if (summary !== undefined) {
      if (typeof summary !== 'string' || summary.trim().length > SUMMARY_LIMIT) {
        throw new ManageError('invalid', `summary is text of at most ${SUMMARY_LIMIT} characters`);
      }
      cleanSummary = summary.trim() || undefined;
    }
    let cleanUpdateIds;
    if (updateIds !== undefined) {
      if (!Array.isArray(updateIds) || updateIds.length > MAX_UPDATE_IDS ||
          updateIds.some((uid) => typeof uid !== 'string' || !uid.trim() || uid.trim().length > UPDATE_ID_LIMIT)) {
        throw new ManageError('invalid', `updateIds is an array of up to ${MAX_UPDATE_IDS} non-empty ids`);
      }
      cleanUpdateIds = [...new Set(updateIds.map((uid) => uid.trim()))];
    }
    if (resetCompanion !== undefined && typeof resetCompanion !== 'boolean') {
      throw new ManageError('invalid', 'resetCompanion is a boolean');
    }
    let companionBefore;
    if (resetCompanion === true) {
      if (!usesProductTexts(env)) {
        throw new ManageError('invalid', 'resetCompanion is only available for product companions');
      }
      if (piece !== 'work') {
        throw new ManageError('invalid', 'resetCompanion is only supported on the work piece');
      }
      const companionFile = personalPiecePath(env, 'companion');
      if (!existsSync(companionFile)) {
        throw new ManageError('invalid', 'prompt/companion.md does not exist to reset');
      }
      companionBefore = readFileSync(companionFile, 'utf8').trim();
    }
    if (cleanUpdateIds?.length) {
      const ownerPiece = resetCompanion === true ? 'companion' : piece;
      const known = new Set(notesForPiece(notes, ownerPiece, env).map((entry) => entry.id));
      const unknown = cleanUpdateIds.filter((uid) => !known.has(uid));
      if (unknown.length) {
        throw new ManageError('invalid', `Unknown updateIds for ${ownerPiece}: ${unknown.join(', ')}`);
      }
    }
    const reviewedDefaultHash = resetCompanion === true
      ? defaultHashFor(defaultsDir, 'companion', env)
      : defaultHashFor(defaultsDir, piece, env);
    const reviewedCompanionDefaultHash = resetCompanion === true
      ? defaultHashFor(defaultsDir, 'companion', env)
      : undefined;
    return {
      id: randomUUID(),
      piece,
      label,
      before,
      after,
      status: 'open',
      ...(mode !== undefined ? { mode } : {}),
      ...(cleanSummary !== undefined ? { summary: cleanSummary } : {}),
      ...(cleanUpdateIds?.length ? { updateIds: cleanUpdateIds } : {}),
      ...(reviewedDefaultHash !== undefined ? { reviewedDefaultHash } : {}),
      ...(resetCompanion === true ? { resetCompanion: true, companionBefore, ...(reviewedCompanionDefaultHash !== undefined ? { reviewedCompanionDefaultHash } : {}) } : {}),
    };
  });
  const open = listProposals({ env }).filter(item => item.kind === 'piece' && item.status === 'open');
  const active = reviewId && open.find(item => item.reviewId === reviewId);
  const changed = new Map();
  for (const [piece, edits] of Map.groupBy(incoming, item => item.piece)) {
    const text = currentPieceText(piece, { env, defaultsDir });
    const hasRewrite = edits.some((item) => item.mode === 'rewrite');
    if (hasRewrite) {
      if (edits.length > 1) {
        throw new ManageError('invalid', `A rewrite edit for ${piece} cannot be combined with other edits on ${piece}`);
      }
      if (edits[0].before.trim() !== text.trim()) {
        throw new ManageError('invalid', `A rewrite edit for ${piece} must match the entire current piece text`);
      }
    }
    const spans = edits.map(item => span(text, item));
    changed.set(piece, { text, spans });
  }
  const incomingHasMigration = incoming.some((item) => item.resetCompanion === true);
  if (incomingHasMigration) {
    if (incoming.filter((item) => item.resetCompanion === true).length > 1 ||
        incoming.some((item) => !item.resetCompanion && (item.piece === 'work' || item.piece === 'companion'))) {
      throw new ManageError('invalid', 'A companion migration cannot be combined with other work or companion edits');
    }
    const migration = incoming.find((item) => item.resetCompanion === true);
    const nextWork = rewrite(changed.get('work').text, [migration]);
    if (!nextWork.trim()) {
      throw new ManageError('invalid', 'A companion migration must leave non-empty working rules in work.md');
    }
  }
  const keep = item => {
    if (incomingHasMigration && (item.piece === 'work' || item.piece === 'companion')) return false;
    if (item.resetCompanion === true && (changed.has('work') || changed.has('companion'))) return false;
    const current = changed.get(item.piece);
    if (!current) return true;
    if (item.mode === 'rewrite' || current.spans.some((next) => next.item.mode === 'rewrite')) return false;
    let old;
    try { old = span(current.text, item); }
    catch (error) { if (error instanceof ManageError) return false; throw error; }
    return !current.spans.some(next => (next.item.before === '' && item.before === '') || (next.start < old.end && old.start < next.end));
  };
  const items = [...(active?.items ?? []).filter(keep), ...incoming];
  // Validate the entire revision before retiring any previous excerpt.
  for (const [piece, { text }] of changed) rewrite(text, items.filter(item => item.piece === piece));
  for (const previous of open) {
    if (previous === active) continue;
    const old = previous.items ?? [previous];
    const retained = old.filter(keep);
    if (old.length !== retained.length) saveProposal(env, retained.length
      ? { ...previous, items: retained, label: retained[0].label }
      : { ...previous, status: 'superseded', closedAt: now() });
  }
  // Unscoped legacy callers still get a flat single proposal. The runtime supplies
  // a review ID per agent run, never from model arguments or a wall-clock window.
  if (!reviewId && !request.items) return saveProposal(env, { ...items[0], kind: 'piece', createdAt: now() });
  return saveProposal(env, { id: active?.id ?? randomUUID(), kind: 'piece', createdAt: active?.createdAt ?? now(),
    status: 'open', label: items[0].label, reviewId, items });
}

export function propose(request, { env = process.env, defaultsDir, now = Date.now, reviewId } = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new ManageError('invalid', 'proposal needs text edits or a picture');
  return editProposals(env, () => {
    if (request.image === undefined) return proposeText(request, { env, defaultsDir, now, reviewId });
    if (request.items !== undefined || request.piece !== undefined) throw new ManageError('invalid', 'Propose a picture separately from text');
    const label = title(request);
    const id = randomUUID();
    if (typeof request.image !== 'string' || !path.isAbsolute(request.image)) throw new ManageError('invalid', 'image is the absolute path of the picture file');
    let bytes;
    try { bytes = readFileSync(request.image); } catch { throw new ManageError('invalid', 'The picture file cannot be read'); }
    const kind = request.target ?? 'avatar';
    if (kind !== 'avatar' && kind !== 'icon') throw new ManageError('invalid', 'Image target must be avatar or icon');
    if (bytes.length > (kind === 'icon' ? PICTURE_LIMIT : DRAWN_PICTURE_LIMIT)) throw new ManageError('too-large', 'The picture is too large');
    const mime = sniffImage(bytes);
    // An icon may be an SVG line drawing; it is checked now and stored as checked.
    let svg;
    if (!mime && kind === 'icon') {
      try { svg = sanitizeSvg(bytes.toString('utf8')); }
      catch (error) { if (error instanceof SvgRefused) throw new ManageError('invalid', error.message); throw error; }
    }
    if (!mime && svg === undefined) throw new ManageError('invalid', kind === 'icon'
      ? 'The icon must be an SVG, JPEG, PNG or WebP image' : 'The picture must be a JPEG, PNG or WebP image');
    const name = `${id}.${svg === undefined ? PICTURE_TYPES[mime] : 'svg'}`;
    mkdirSync(companionPaths(env).proposals, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(companionPaths(env).proposals, name), svg ?? bytes, { mode: 0o600 });
    for (const open of listProposals({ env }).filter(item => item.status === 'open' && item.kind === kind))
      saveProposal(env, { ...open, status: 'superseded', closedAt: now() });
    return saveProposal(env, { id, kind, createdAt: now(), status: 'open', label, image: name });
  });
}

function decline(item, reason) {
  const note = typeof reason === 'string' ? reason.trim() : '';
  return { ...item, status: 'declined', ...(note && { reason: note }) };
}

/** Each check belongs to the immutable ID of the exact excerpt the person saw. */
export function decideProposal(id, decision, { env = process.env, defaultsDir, now = Date.now, io } = {}) {
  return editProposals(env, () => {
    const proposal = readProposal(env, id);
    if (proposal.status !== 'open') throw new ManageError('closed', `This proposal is ${proposal.status}`, 409);
    const { applyIds, declineIds, reasons, reason, confirmResetCompanionIds } = decision;
    const all = proposal.items ?? [proposal];
    if (!Array.isArray(applyIds) || !Array.isArray(declineIds)) throw new ManageError('invalid', 'Supply both applyIds and declineIds');
    const ids = [...applyIds, ...declineIds];
    const decided = new Set(ids);
    if (ids.length !== decided.size || ids.length !== all.length || !all.every(item => decided.has(item.id)))
      throw new ManageError('changed', 'This proposal changed. Review the updated items before deciding.', 409);
    const apply = new Set(applyIds);
    const appliedMigrations = all.filter((item) => apply.has(item.id) && item.resetCompanion === true);
    if (appliedMigrations.length > 0) {
      if (!usesProductTexts(env)) {
        throw new ManageError('invalid', 'resetCompanion is only available for product companions');
      }
      const confirmed = new Set(Array.isArray(confirmResetCompanionIds) ? confirmResetCompanionIds : []);
      if (!appliedMigrations.every((item) => confirmed.has(item.id))) {
        throw new ManageError('confirm-reset-required', 'Review and confirm the companion.md reset before applying this migration.', 409);
      }
      if (appliedMigrations.length > 1 ||
          all.some((item) => apply.has(item.id) && !item.resetCompanion && (item.piece === 'work' || item.piece === 'companion'))) {
        throw new ManageError('invalid', 'A companion migration cannot be combined with other work or companion edits');
      }
    }
    const closedAt = now();
    if (proposal.kind !== 'piece') {
      if (!apply.size) return saveProposal(env, { ...decline(proposal, reason ?? reasons?.[id]), closedAt });
      const bytes = readFileSync(path.join(companionPaths(env).proposals, proposal.image));
      if (proposal.image.endsWith('.svg')) storeIconSvg(bytes.toString('utf8'), env);
      else storePicture(bytes, env, proposal.kind);
      return saveProposal(env, { ...proposal, status: 'applied', closedAt });
    }
    const items = all.map(item => apply.has(item.id) ? { ...item }
      : decline(item, reasons?.[item.id] ?? (all.length === 1 ? reason : undefined)));
    const plans = [];
    const stalePieces = new Set();
    for (const [piece, edits] of Map.groupBy(items.filter(item => apply.has(item.id)), item => item.piece)) {
      let result;
      const migration = edits.find(item => item.resetCompanion === true);
      try {
        const currentText = currentPieceText(piece, { env, defaultsDir });
        const hasRewrite = edits.some((item) => item.mode === 'rewrite');
        if (hasRewrite && (edits.length > 1 || edits[0].before.trim() !== currentText.trim())) {
          throw new ManageError('stale', `The ${piece} piece changed since this rewrite was proposed`, 409);
        }
        if (migration) {
          const companionFile = personalPiecePath(env, 'companion');
          if (!existsSync(companionFile)) throw new ManageError('stale', 'prompt/companion.md no longer exists', 409);
          if (typeof migration.companionBefore === 'string' &&
              readFileSync(companionFile, 'utf8').trim() !== migration.companionBefore.trim()) {
            throw new ManageError('stale', 'prompt/companion.md changed since this proposal was written', 409);
          }
          const expectedCompanionHash = migration.reviewedCompanionDefaultHash ?? migration.reviewedDefaultHash;
          if (expectedCompanionHash !== undefined) {
            const liveCompanionHash = defaultHashFor(defaultsDir, 'companion', env);
            if (liveCompanionHash !== expectedCompanionHash) {
              throw new ManageError('stale', 'Bundled companion.pi.md changed since this migration was proposed', 409);
            }
          }
        }
        result = rewrite(currentText, edits);
        if (migration && !result.trim()) {
          throw new ManageError('stale', 'A companion migration must leave non-empty working rules in work.md', 409);
        }
      }
      catch (error) {
        if (!(error instanceof ManageError)) throw error;
        for (const item of edits) item.status = 'stale';
        stalePieces.add(piece);
        continue;
      }
      plans.push({ piece, edits, result, migration });
    }
    // Build every file write/delete and updates.json mutation in memory first,
    // then commit them together via two-phase ENOSPC-safe `commitFileOps`.
    const ops = [];
    let nextState = readUpdatesState(env);
    let stateDirty = false;
    const baseOps = new Map();
    const recordPlan = (targetPiece, outcome, { updateIds, expectedDefaultHash, advanceBase }) => {
      const planned = planResolveUpdate(nextState, targetPiece, outcome, {
        defaultsDir,
        env,
        updateIds,
        expectedDefaultHash,
        advanceBase,
      });
      nextState = planned.state;
      stateDirty = true;
      if (planned.baseFile && planned.baseContent !== null && !baseOps.has(planned.baseFile)) {
        baseOps.set(planned.baseFile, planned.baseContent);
      }
    };
    for (const { piece, edits, result, migration } of plans) {
      const targetFile = personalPiecePath(env, piece);
      const defaultText = defaultsDir && existsSync(defaultPiecePath(defaultsDir, piece, env))
        ? readFileSync(defaultPiecePath(defaultsDir, piece, env), 'utf8').trim() : undefined;
      const product = usesProductTexts(env);
      const pieceInfo = PIECES.find((value) => value.id === piece);
      if (!product && !pieceInfo?.optional && !result.trim()) {
        throw new ManageError('invalid', `Companion ${env.RUBATO_COMPANION_ID} requires a non-empty ${piece} piece`);
      }
      const shouldRemoveTarget = !result.trim() || (product && result.trim() === defaultText);
      ops.push({ file: targetFile, content: shouldRemoveTarget ? null : result.trim() + '\n' });
      if (shouldRemoveTarget) ops.push({ file: basePiecePath(env, piece), content: null });
      if (migration) {
        ops.push({ file: personalPiecePath(env, 'companion'), content: null });
        ops.push({ file: basePiecePath(env, 'companion'), content: null });
        const expectedCompanionHash = migration.reviewedCompanionDefaultHash ?? migration.reviewedDefaultHash;
        if (migration.updateIds?.length || expectedCompanionHash !== undefined) {
          recordPlan('companion', 'applied', {
            updateIds: migration.updateIds ?? [],
            expectedDefaultHash: expectedCompanionHash,
            advanceBase: false,
          });
        }
      } else {
        for (const edit of edits) {
          if (!edit.updateIds?.length && edit.reviewedDefaultHash === undefined) continue;
          const hasSamePieceDeclined = items.some((other) => other.piece === piece && other.status === 'declined');
          recordPlan(piece, 'applied', {
            updateIds: edit.updateIds ?? [],
            expectedDefaultHash: edit.reviewedDefaultHash,
            advanceBase: edit.reviewedDefaultHash !== undefined && !shouldRemoveTarget && !hasSamePieceDeclined,
          });
        }
      }
      for (const item of edits) item.status = 'applied';
    }
    // Declined items always record their own pinned updateIds (partial adoption stays `applied`),
    // and unannotated minor updates advance `.base/` when `reviewedDefaultHash` matches.
    for (const item of items) {
      if (item.status !== 'declined') continue;
      const ownerPiece = item.resetCompanion === true ? 'companion' : item.piece;
      const expectedHash = item.resetCompanion === true
        ? (item.reviewedCompanionDefaultHash ?? item.reviewedDefaultHash)
        : item.reviewedDefaultHash;
      if (!item.updateIds?.length && expectedHash === undefined) continue;
      if (stalePieces.has(item.piece)) continue;
      recordPlan(ownerPiece, 'declined', {
        updateIds: item.updateIds ?? [],
        expectedDefaultHash: expectedHash,
        advanceBase: expectedHash !== undefined && !items.some((other) => other.piece === ownerPiece && other.status === 'stale'),
      });
    }
    for (const [baseFile, baseContent] of baseOps) {
      ops.push({ file: baseFile, content: baseContent });
    }
    if (stateDirty) {
      ops.push({ file: updatesStatePath(env), content: JSON.stringify(nextState, null, 2) + '\n' });
    }
    const nextProposal = !proposal.items
      ? { ...items[0], closedAt }
      : { ...proposal, items, status: items.some(item => item.status === 'stale') ? 'stale' : apply.size ? 'applied' : 'declined', closedAt };
    ops.push({ file: proposalFile(env, id), content: JSON.stringify(nextProposal, null, 2) + '\n' });
    commitFileOps(ops, io, { env });
    return nextProposal;
  });
}

// Flat records use the proposal ID as the item ID. An old client cannot implicitly
// approve newly added edits it has never seen.
export function applyProposal(id, options) {
  const result = decideProposal(id, { applyIds: [id], declineIds: [], confirmResetCompanionIds: options?.confirmResetCompanionIds }, options);
  if (result.status === 'stale') throw new ManageError('stale', 'The piece changed since this was proposed; ask for it again', 409);
  return result;
}

export function declineProposal(id, options = {}) {
  return decideProposal(id, { applyIds: [], declineIds: [id], reason: options.reason }, options);
}
