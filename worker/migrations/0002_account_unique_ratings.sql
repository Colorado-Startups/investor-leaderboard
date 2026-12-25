-- SPDX-License-Identifier: CC0-1.0
-- Rebuild verified_ratings with edition-independent UNIQUE (target_id, rater_hash) so each
-- verified Colorado Startups account holds one updatable rating per investor across editions.

CREATE TABLE verified_ratings_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  scores_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0),
  UNIQUE (target_id, rater_hash)
);

INSERT INTO verified_ratings_new (
  created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score
)
SELECT
  created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score
FROM (
  SELECT
    created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score,
    ROW_NUMBER() OVER (
      PARTITION BY target_id, rater_hash
      ORDER BY updated_at DESC, created_at DESC, id DESC
    ) AS rn
  FROM verified_ratings
)
WHERE rn = 1;

DROP TABLE verified_ratings;
ALTER TABLE verified_ratings_new RENAME TO verified_ratings;

CREATE INDEX IF NOT EXISTS idx_investor_ratings_target
  ON verified_ratings (edition, target_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_investor_ratings_target_all
  ON verified_ratings (target_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_investor_ratings_rater
  ON verified_ratings (rater_hash, updated_at DESC);
