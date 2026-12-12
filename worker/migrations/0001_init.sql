-- D1 schema for Colorado Investor Leaderboard 7-criteria Karma ratings, one-click email tokens,
-- March/April Proof Vault, and materialized public Proof standings.
-- Zero raw email addresses or PII stored; rater_hash and token_hash hold SHA-256 digests.

CREATE TABLE IF NOT EXISTS rating_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scores_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0)
);

CREATE INDEX IF NOT EXISTS idx_rating_tokens_hash
  ON rating_tokens (token_hash);

CREATE INDEX IF NOT EXISTS idx_rating_tokens_expires
  ON rating_tokens (expires_at);

CREATE TABLE IF NOT EXISTS verified_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  scores_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0),
  UNIQUE (edition, target_id, rater_hash)
);

CREATE INDEX IF NOT EXISTS idx_investor_ratings_target
  ON verified_ratings (edition, target_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS proof_vault_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  verified_usd INTEGER NOT NULL CHECK (verified_usd >= 0),
  colorado_only INTEGER NOT NULL DEFAULT 1 CHECK (colorado_only = 1),
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  published_at TEXT,
  purge_after TEXT
);

CREATE INDEX IF NOT EXISTS idx_proof_vault_purge
  ON proof_vault_submissions (purge_after);

CREATE INDEX IF NOT EXISTS idx_proof_vault_edition
  ON proof_vault_submissions (edition, verified, target_id);

CREATE TABLE IF NOT EXISTS proof_standings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  cycle_year INTEGER NOT NULL,
  display_range TEXT NOT NULL,
  proof_percentile INTEGER NOT NULL CHECK (proof_percentile >= 0 AND proof_percentile <= 100),
  published_at TEXT NOT NULL,
  UNIQUE (edition, target_id)
);

CREATE INDEX IF NOT EXISTS idx_proof_standings_edition
  ON proof_standings (edition, proof_percentile DESC, target_id ASC);
