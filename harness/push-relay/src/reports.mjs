// Error reports from Rubato apps (POST /v1/reports in relay.mjs). An app sends a report by itself
// when it shows an error, including redacted tails of its engine and server logs; pressing "Send
// logs" sends a manual `logs` report on demand (t3-integration/src/reports/service.mjs). Older
// clients may still omit `logs` on `kind: 'error'`. There is no account: an install sends a random
// id it keeps, and a rate limit per address keeps a loop or a stranger from filling the table.
//
//   POST /v1/reports  { kind: 'error' | 'logs', installId, appVersion, platform, arch?, source?, message, logs? } → { reportId }

/** Error and logs reports carry the tails of a few files; the rest of a body is small. */
export const MAX_REPORT_BODY = 320 * 1024;
export const MAX_LOGS = 256 * 1024;
export const MAX_MESSAGE = 4096;
/** Reports are for fixing today's failures, not an archive. */
export const REPORT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Eight characters a person can read out: no 0/O or 1/I. */
export function reportId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
}

/** `fail(status, code, message)` throws the relay's HTTP error. */
export function readReport(value, fail) {
  const field = (name, max, { optional = false } = {}) => {
    const item = value[name];
    if (optional && (item === undefined || item === null || item === '')) return null;
    if (typeof item !== 'string' || !item.trim()) fail(400, 'invalid', `${name} is required`);
    return item.trim().slice(0, max);
  };
  const kind = value.kind;
  if (kind !== 'error' && kind !== 'logs') fail(400, 'invalid', 'kind must be error or logs');
  const installId = field('installId', 64);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(installId)) fail(400, 'invalid', 'installId is not an install id');
  const logs = field('logs', MAX_LOGS, { optional: kind === 'error' });
  return { kind, installId, appVersion: field('appVersion', 32), platform: field('platform', 32),
    arch: field('arch', 32, { optional: true }), source: field('source', 128, { optional: true }),
    message: field('message', MAX_MESSAGE), logs };
}

export async function storeReport(db, report, now) {
  const id = reportId();
  await db.batch([
    db.prepare('DELETE FROM reports WHERE created_at < ?').bind(now - REPORT_RETENTION_MS),
    db.prepare('INSERT INTO reports (id, created_at, kind, install_id, app_version, platform, arch, source, message, logs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, now, report.kind, report.installId, report.appVersion, report.platform, report.arch, report.source, report.message, report.logs),
  ]);
  return id;
}
