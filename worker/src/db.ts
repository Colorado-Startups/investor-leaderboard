// Cloudflare D1 rating aggregation, Turnstile verification, and March/April Proof Vault with 90-day purge.

import {
  BAYESIAN_PRIOR_MEAN,
  BAYESIAN_SHRINKAGE_M,
  computePurgeTimestamp,
  DECAY_HALF_LIFE_MONTHS,
  decayedWeightedMean,
  DEFAULT_VISIBILITY_MODE,
  formatProofRangeUsd,
  isTierPublic,
  RATING_MAX,
  RATING_MIN,
  RATING_MIN_PUBLIC,
  RAW_PROOF_PURGE_DAYS,
  roundRating,
  tierForScore,
  bayesianScore,
  type KarmaTier,
  type VisibilityMode,
} from "./tiers.ts";

export interface D1Result<T = Record<string, unknown>> {
  readonly results?: readonly T[];
  readonly success: boolean;
  readonly meta?: { readonly changes?: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export const INVESTOR_CRITERIA_WEIGHTS: Readonly<Record<string, number>> = {
  founder_friendliness: 0.20,
  process_speed: 0.15,
  post_invest_support: 0.15,
  colorado_commitment: 0.15,
  domain_insight: 0.15,
  follow_on_network: 0.10,
  communication_trust: 0.10,
};

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MS_PER_MONTH = 30.4375 * 86_400_000;

export interface VerifiedRatingRow {
  readonly target_id: string;
  readonly scores_json: string;
  readonly weighted_score: number;
  readonly updated_at: string;
}

export interface ProofVaultRow {
  readonly id: number;
  readonly edition: string;
  readonly target_id: string;
  readonly verified_usd: number;
  readonly colorado_only: number;
  readonly verified: number;
  readonly published_at: string | null;
  readonly purge_after: string | null;
}

export interface PublicKarmaEntry {
  readonly target_id: string;
  readonly ratings_count: number;
  readonly weighted_score: number;
  readonly bayesian_score: number;
  readonly tier: Pick<KarmaTier, "id" | "label" | "tone">;
  readonly updated_at: string;
}

export interface PublicKarmaResult {
  readonly edition: string;
  readonly visibility_mode: VisibilityMode;
  readonly min_ratings: number;
  readonly entries: readonly PublicKarmaEntry[];
  readonly gated_target_ids: readonly string[];
  readonly collecting_target_ids: readonly string[];
}

export interface PublicProofStanding {
  readonly target_id: string;
  readonly edition: string;
  readonly display_range: string;
  readonly percentile: number;
  readonly verified: true;
  readonly published_at: string;
  readonly purge_after: string;
}

export function computeWeightedCriteriaScore(scores: unknown): number {
  if (scores === null || typeof scores !== "object" || Array.isArray(scores)) {
    throw new Error("scores must be an object with all seven criteria");
  }
  const map = scores as Record<string, unknown>;
  const expectedKeys = Object.keys(INVESTOR_CRITERIA_WEIGHTS);
  const actualKeys = Object.keys(map);
  if (actualKeys.length !== expectedKeys.length || !expectedKeys.every((k) => Object.hasOwn(map, k))) {
    throw new Error("all seven investor criteria are required");
  }
  let weighted = 0;
  for (const key of expectedKeys) {
    const val = map[key];
    if (typeof val !== "number" || !Number.isFinite(val) || val < RATING_MIN || val > RATING_MAX) {
      throw new Error(`criterion ${key} must be between 1 and 5`);
    }
    weighted += val * INVESTOR_CRITERIA_WEIGHTS[key]!;
  }
  return roundRating(weighted);
}

export async function hashRaterIdentity(raterToken: string, salt: string): Promise<string> {
  if (!raterToken.trim() || !salt.trim()) {
    throw new Error("raterToken and salt must be non-empty");
  }
  const bytes = new TextEncoder().encode(`${salt}:${raterToken.trim().toLowerCase()}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyTurnstileToken(
  token: string,
  secret: string,
  remoteIp?: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  if (!token.trim() || !secret.trim()) return false;
  const body = new URLSearchParams({ secret, response: token.trim() });
  if (remoteIp) body.set("remoteip", remoteIp);
  const res = await fetchFn("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) return false;
  const parsed = (await res.json()) as { success?: unknown };
  return parsed.success === true;
}

export async function upsertVerifiedRating(
  db: D1Database,
  input: {
    readonly edition: string;
    readonly targetId: string;
    readonly raterHash: string;
    readonly scores: unknown;
    readonly note?: string;
    readonly nowIso?: string;
  },
): Promise<{ readonly weightedScore: number }> {
  if (!SLUG_RE.test(input.edition) || !SLUG_RE.test(input.targetId)) {
    throw new Error("invalid edition or targetId");
  }
  if (!/^[a-f0-9]{64}$/.test(input.raterHash)) {
    throw new Error("raterHash must be a 64-char hex digest");
  }
  const weightedScore = computeWeightedCriteriaScore(input.scores);
  const nowIso = input.nowIso ?? new Date().toISOString();
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 400) : null;
  const scoresJson = JSON.stringify(input.scores);

  await db
    .prepare(
      `INSERT INTO verified_ratings (created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(edition, target_id, rater_hash)
       DO UPDATE SET updated_at = excluded.updated_at, scores_json = excluded.scores_json, weighted_score = excluded.weighted_score, note = excluded.note`,
    )
    .bind(nowIso, nowIso, input.edition, input.targetId, input.raterHash, scoresJson, weightedScore, note || null)
    .run();

  return { weightedScore };
}

export async function listPublicKarmaStandings(
  db: D1Database,
  edition: string,
  options: { readonly visibilityMode?: VisibilityMode; readonly nowIso?: string } = {},
): Promise<PublicKarmaResult> {
  const mode = options.visibilityMode ?? DEFAULT_VISIBILITY_MODE;
  const nowMs = Date.parse(options.nowIso ?? new Date().toISOString());
  if (!Number.isFinite(nowMs)) throw new Error("invalid nowIso timestamp");

  const result = await db
    .prepare("SELECT target_id, scores_json, weighted_score, updated_at FROM verified_ratings WHERE edition = ?")
    .bind(edition)
    .all<VerifiedRatingRow>();

  const rows = result.results ?? [];
  const grouped = new Map<string, VerifiedRatingRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.target_id) ?? [];
    list.push(row);
    grouped.set(row.target_id, list);
  }

  const entries: PublicKarmaEntry[] = [];
  const gatedTargetIds: string[] = [];
  const collectingTargetIds: string[] = [];

  for (const [targetId, targetRows] of grouped.entries()) {
    if (targetRows.length < RATING_MIN_PUBLIC) {
      collectingTargetIds.push(targetId);
      continue;
    }
    const decayedInputs = targetRows.map((row) => {
      const updatedMs = Date.parse(row.updated_at);
      const monthsAgo = Number.isFinite(updatedMs) ? Math.max(0, (nowMs - updatedMs) / MS_PER_MONTH) : 0;
      return { score: row.weighted_score, monthsAgo };
    });
    const rawMean = decayedWeightedMean(decayedInputs, DECAY_HALF_LIFE_MONTHS);
    if (rawMean === null) continue;
    const smoothed = roundRating(bayesianScore(rawMean, targetRows.length, BAYESIAN_SHRINKAGE_M, BAYESIAN_PRIOR_MEAN));
    const tier = tierForScore(smoothed);
    if (!isTierPublic(tier, targetRows.length, mode, RATING_MIN_PUBLIC)) {
      gatedTargetIds.push(targetId);
      continue;
    }
    const latest = targetRows.reduce((best, cur) => (cur.updated_at > best.updated_at ? cur : best), targetRows[0]!);
    entries.push({
      target_id: targetId,
      ratings_count: targetRows.length,
      weighted_score: roundRating(rawMean),
      bayesian_score: smoothed,
      tier: { id: tier.id, label: tier.label, tone: tier.tone },
      updated_at: latest.updated_at,
    });
  }

  entries.sort((a, b) => b.bayesian_score - a.bayesian_score || a.target_id.localeCompare(b.target_id, "en"));
  gatedTargetIds.sort((a, b) => a.localeCompare(b, "en"));
  collectingTargetIds.sort((a, b) => a.localeCompare(b, "en"));

  return {
    edition,
    visibility_mode: mode,
    min_ratings: RATING_MIN_PUBLIC,
    entries,
    gated_target_ids: gatedTargetIds,
    collecting_target_ids: collectingTargetIds,
  };
}

export async function submitProofVaultEntry(
  db: D1Database,
  input: {
    readonly edition: string;
    readonly targetId: string;
    readonly verifiedUsd: number;
    readonly coloradoOnly: boolean;
    readonly nowIso?: string;
  },
): Promise<void> {
  if (!SLUG_RE.test(input.edition) || !SLUG_RE.test(input.targetId)) {
    throw new Error("invalid edition or targetId");
  }
  if (input.coloradoOnly !== true) {
    throw new Error("only Colorado-headquartered company deployments qualify");
  }
  if (!Number.isInteger(input.verifiedUsd) || input.verifiedUsd < 0) {
    throw new Error("verifiedUsd must be a nonnegative integer");
  }
  const nowIso = input.nowIso ?? new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO proof_vault_submissions (created_at, edition, target_id, verified_usd, colorado_only, verified, published_at, purge_after)
       VALUES (?, ?, ?, ?, 1, 0, NULL, NULL)`,
    )
    .bind(nowIso, input.edition, input.targetId, input.verifiedUsd)
    .run();
}

export async function publishProofVaultEdition(
  db: D1Database,
  edition: string,
  publishedAtIso: string = new Date().toISOString(),
  purgeDays = RAW_PROOF_PURGE_DAYS,
): Promise<{ readonly purgeAfter: string; readonly publishedCount: number }> {
  const purgeAfter = computePurgeTimestamp(publishedAtIso, purgeDays);
  const res = await db
    .prepare(
      `UPDATE proof_vault_submissions
       SET verified = 1, published_at = ?, purge_after = ?
       WHERE edition = ? AND colorado_only = 1`,
    )
    .bind(publishedAtIso, purgeAfter, edition)
    .run();
  return { purgeAfter, publishedCount: res.meta?.changes ?? 0 };
}

export async function listPublicProofStandings(
  db: D1Database,
  edition: string,
): Promise<readonly PublicProofStanding[]> {
  const res = await db
    .prepare(
      `SELECT target_id, edition, verified_usd, published_at, purge_after
       FROM proof_vault_submissions
       WHERE edition = ? AND verified = 1 AND colorado_only = 1 AND published_at IS NOT NULL`,
    )
    .bind(edition)
    .all<ProofVaultRow>();

  const rows = [...(res.results ?? [])].sort(
    (a, b) => b.verified_usd - a.verified_usd || a.target_id.localeCompare(b.target_id, "en"),
  );
  const total = rows.length;
  return rows.map((row) => {
    const firstTie = rows.findIndex((other) => other.verified_usd === row.verified_usd);
    const percentile = total <= 1 ? 100 : Math.round(((total - 1 - firstTie) / (total - 1)) * 100);
    return {
      target_id: row.target_id,
      edition: row.edition,
      display_range: formatProofRangeUsd(row.verified_usd),
      percentile,
      verified: true,
      published_at: row.published_at ?? "",
      purge_after: row.purge_after ?? "",
    };
  });
}

export async function purgeExpiredProofVault(
  db: D1Database,
  nowIso: string = new Date().toISOString(),
): Promise<{ readonly purgedCount: number }> {
  if (!Number.isFinite(Date.parse(nowIso))) {
    throw new Error("nowIso must be a valid ISO timestamp");
  }
  const res = await db
    .prepare("DELETE FROM proof_vault_submissions WHERE purge_after IS NOT NULL AND purge_after <= ?")
    .bind(nowIso)
    .run();
  return { purgedCount: res.meta?.changes ?? 0 };
}
