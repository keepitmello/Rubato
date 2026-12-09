import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Minimal D1-compatible test double backed by Node's built-in in-memory SQLite. */
export function createTestD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(path.join(migrationsDir, '0001_daily_quota.sql'), 'utf8'));

  function prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let params = [];
    const bound = {
      bind(...values) {
        params = values;
        return bound;
      },
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return { results: stmt.all(...params) };
      },
      async run() {
        const info = stmt.run(...params);
        return { meta: { changes: info.changes } };
      },
    };
    return bound;
  }

  return { prepare, sqlite };
}
