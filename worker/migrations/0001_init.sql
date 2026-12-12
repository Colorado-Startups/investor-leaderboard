-- D1 schema for Colorado Investor Leaderboard 7-criteria Karma ratings and March/April Proof Vault.
-- Zero raw email addresses or PII stored; rater_hash holds a one-way salted SHA-256 digest.

CREATE TABLE IF NOT EXISTS verified_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  scores_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0),
  note TEXT,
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
