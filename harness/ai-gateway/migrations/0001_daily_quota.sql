-- Per-subject daily usage counters keyed by UTC date (YYYY-MM-DD).
-- Subject identifiers are SHA-256 prefixes so raw IPs and device IDs are not stored in plaintext.
CREATE TABLE IF NOT EXISTS daily_usage (
  bucket_date TEXT NOT NULL,
  subject TEXT NOT NULL,
  metric TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bucket_date, subject, metric)
);

CREATE INDEX IF NOT EXISTS idx_daily_usage_date ON daily_usage (bucket_date);
