// A presentation is shared by the native and ACP rooms. Nothing here starts
// a turn or writes to a session journal. Only a confirmed choice enters chat.
import { createHash } from 'node:crypto';
import { readSettings, readState } from './companion.mjs';
import { companionEnv, DEFAULT_COMPANION_ID } from './registry.mjs';
import { PROPOSAL_CARD_PREFIX, resolveProposalCards, savePresentation } from './presentations.mjs';
import { detectAuthorEnvironment, isAuthorOnly, mutateProposal, readProposals } from './proposal-store.mjs';
import { proposalEnvironment } from './proposal-target.mjs';
import { enqueueMessage, listOutbox, pairedChatId, readMessengerSettings, readOutboxRow, TELEGRAM_ENABLED, updateOutboxRow } from './messenger/store.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const keyFor = id => `${PROPOSAL_CARD_PREFIX}${id.length <= 110 ? id : digest(id)}`;
const plain = (value, max = 1200) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, max) : '';
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const korean = p => /^ko\b/i.test(p.brief.locale);
const launching = p => p.state === 'in_progress' && p.action?.result === 'starting';
const segno = env => (env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID) === DEFAULT_COMPANION_ID;
const queued = (p, env) => p.version === 2 && p.state === 'ready_for_user' && !p.decision?.kind && !p.decision?.at &&
  (p.origin.environment === 'legacy' || p.origin.environment === proposalEnvironment(env)) &&
  p.review?.reviewer === DEFAULT_COMPANION_ID && p.review.verdict === 'ready_for_user' && Number.isSafeInteger(p.publication?.revision) &&
  p.publication.revision > 0 && p.publication.chatDeliveryId === `${p.id}:${p.publication.revision}`;

function message(p) {
  const ko = korean(p);
  const summary = plain(p.review.summary);
  const advice = plain(p.review.recommendation);
  const choices = p.kind === 'skill'
    ? [['approve', ko ? '적용하기' : 'Apply']]
    : [['dispatch', ko ? '에이전트에게 수정 맡기기' : 'Ask an agent to fix it'], ['mark-fixed', ko ? '이미 해결됨' : 'Already fixed']];
  choices.push(['reject', ko ? '거절하기' : 'Reject']);
  const actions = choices.map(([id, label], index) => {
    const check = id === 'dispatch'
      ? (ko ? '대상 폴더와 할 일, 완료 조건을 보여주고 확인받아 줘.' : 'Confirm the folder, task and completion check with me.')
      : (ko ? '먼저 내용을 보여주고 내 확인을 받아 줘.' : 'Show me the details first and wait for my confirmation.');
    return { kind: 'choose', id, label, primary: index === 0,
      replyText: `${ko ? '제안' : 'Proposal'} ${p.id} · ${label} — ${check}` };
  });
  const lines = [summary, advice, `${ko ? '제안' : 'Proposal'} ${p.id}`].filter(Boolean);
  return {
    card: { key: keyFor(p.publication.chatDeliveryId), title: plain(p.brief.action, 160) || (ko ? '일하는 방법 개선' : 'Work improvement'),
      takeaway: summary.slice(0, 400), html: lines.map(line => `<p>${escape(line)}</p>`).join(''), actions },
    text: [...lines, `${ko ? '답장으로 선택해 줘' : 'Reply with your choice'}: ${choices.map(([, label]) => label).join(' / ')}`].join('\n'),
  };
}

function mirrorTarget(env) {
  if (!TELEGRAM_ENABLED && env.RUBATO_COMPANION_TELEGRAM !== '1') return;
  const settings = readMessengerSettings(env);
  if (settings.enabled && settings.outbound) return pairedChatId(env);
}

export async function deliverProposals({ memoryRoot, repoRoot, home, env = process.env, ctx, now = Date.now,
  present = savePresentation, enqueue = enqueueMessage, onError = ctx?.onError, allowBundledProposals } = {}) {
  const result = { sent: 0, failed: 0 };
  if (!segno(env)) return result;
  const room = companionEnv(DEFAULT_COMPANION_ID, home ? { ...env, HOME: home, USERPROFILE: home } : env);
  if (env.RUBATO_COMPANION_TELEGRAM !== undefined) room.RUBATO_COMPANION_TELEGRAM = env.RUBATO_COMPANION_TELEGRAM;
  const records = readProposals(memoryRoot);
  // Recover a committed decision even if the app crashed before updating the
  // room. This only closes existing cards and never creates a room or a delivery.
  try {
    resolveProposalCards(records.map(decisionFor).filter(Boolean), room);
  } catch (error) {
    result.failed++;
    onError?.(error);
  }
  if (!readSettings(room).enabled || !readState(room).sessionId) return result;
  for (const candidate of records) {
    if (ctx?.signal?.aborted) break;
    if (!queued(candidate, room) || candidate.publication.sentAt) continue;
    try {
      let saved = false;
      await mutateProposal(memoryRoot, candidate.id, p => {
        if (!queued(p, room) || p.publication.sentAt || !readSettings(room).enabled) return;
        if (isAuthorOnly(p, { repoRoot }) &&
          (p.target.owner !== 'author' || !detectAuthorEnvironment({ repoRoot, env, allowBundledProposals }).isAuthor)) return;
        const sessionId = readState(room).sessionId;
        if (!sessionId) return;
        const { card, text } = message(p);
        const deliveryId = p.publication.chatDeliveryId;
        const chat = mirrorTarget(room);
        // Both local sinks have deterministic keys. No network or asynchronous
        // work under this lock, even when the previous process died before save.
        present(card, sessionId, room, { once: true });
        if (chat) enqueue({ source: 'reply', target: 'user', text }, room,
          { proposal: { memoryRoot, id: p.id, deliveryId, pair: digest(chat) } });
        saved = true;
        return { ...p, publication: { ...p.publication, sentAt: new Date(now()).toISOString() } };
      });
      if (saved) result.sent++;
    } catch (error) {
      result.failed++;
      onError?.(error);
    }
  }
  return result;
}

// The messenger owns network delivery. Take the row only once, even if two
// services saw it queued. Telegram has no idempotency key: an interrupted
// request stays failed rather than risking a second notification on restart.
export async function claimProposalReply(row, env, held) {
  const { memoryRoot, id, deliveryId, pair } = row.proposal;
  let claimed = false;
  await mutateProposal(memoryRoot, id, p => {
    if (readOutboxRow(row.id, env)?.state !== 'queued') return;
    if (launching(p)) return;
    const chat = mirrorTarget(env);
    if (held || !segno(env) || !readSettings(env).enabled || !chat || digest(chat) !== pair ||
        !queued(p, env) || p.publication.chatDeliveryId !== deliveryId || row.target !== 'user') {
      updateOutboxRow(row.id, { state: 'rejected' }, env);
      return;
    }
    if (!p.publication.sentAt) return;
    updateOutboxRow(row.id, { state: 'failed', error: 'Telegram delivery not confirmed' }, env);
    claimed = true;
  });
  return claimed;
}

// A presentation isn't a model turn. Anchor a Telegram reply to a known
// receipt, never to user-supplied quote text or the most recent proposal.
export function proposalReplyText(messageId, chatId, text, env) {
  if (!segno(env) || !Number.isSafeInteger(messageId)) return text;
  const row = listOutbox(env).find(r => r.state === 'sent' && r.proposal?.pair === digest(chatId) &&
    r.telegramMessageIds?.includes(messageId));
  if (!row) return text;
  return `${text}\n[rubato_control proposals show ${row.proposal.id} · confirm before approve/reject/dispatch/mark-fixed]`;
}

function decisionFor(p) {
  const id = p.publication?.chatDeliveryId;
  if (!id || id !== `${p.id}:${p.publication.revision}`) return;
  // A launch reservation may still roll back to ready on an engine error.
  if (launching(p)) return;
  const labels = korean(p)
    ? { in_progress: '수정 중', approved: p.kind === 'skill' ? '적용됨' : '해결됨', rejected: '거절됨' }
    : { in_progress: 'In progress', approved: p.kind === 'skill' ? 'Applied' : 'Fixed', rejected: 'Rejected' };
  if (Object.hasOwn(labels, p.state)) return { key: keyFor(id), state: p.state, replyText: labels[p.state] };
}

// Called after a committed decision, whether it came from the app or control.
export function syncProposalDecision(p, env = process.env) {
  const decision = decisionFor(p);
  if (decision && segno(env)) resolveProposalCards([decision], companionEnv(DEFAULT_COMPANION_ID, env));
}
