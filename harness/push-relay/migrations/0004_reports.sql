-- What a Rubato app reports when it shows an error (reports.mjs): short ones on their own, the
-- log tail only when the person pressed "Send logs". Rows older than 90 days are dropped on insert.
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('error', 'logs')),
  install_id TEXT NOT NULL,
  app_version TEXT,
  platform TEXT,
  arch TEXT,
  source TEXT,
  message TEXT NOT NULL,
  logs TEXT
);
CREATE INDEX reports_created ON reports (created_at);
CREATE INDEX reports_install ON reports (install_id, created_at);
