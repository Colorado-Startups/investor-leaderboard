// Cloudflare D1 rating aggregation, verified account-session auth (immutable sub-keyed),
// Turnstile verification, GET /api/ratings/mine lookups, and March/April Proof Vault with 90-day raw purge.

import {
  BAYESIAN_PRIOR_MEAN,
  BAYESIAN_SHRINKAGE_M,
  bayesianScore,
  computePurgeTimestamp,
  DECAY_HALF_LIFE_MONTHS,
  decayedWeightedSummary,
  DEFAULT_VISIBILITY_MODE,
  formatProofRangeUsd,
  isTierPublic,
  RATING_MAX,
  RATING_MIN,
  RATING_MIN_PUBLIC,
  RAW_PROOF_PURGE_DAYS,
  roundRating,
  tierForScore,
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
  batch(statements: readonly D1PreparedStatement[]): Promise<D1Result[]>;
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
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MS_PER_DAY = 86_400_000;
const MS_PER_MONTH = 30.4375 * MS_PER_DAY;

export interface VerifiedRatingRow {
  readonly target_id: string;
  readonly scores_json: string;
  readonly weighted_score: number;
  readonly updated_at: string;
}

export interface MyRatingRow {
  readonly target_id: string;
  readonly edition: string;
  readonly scores_json: string;
  readonly weighted_score: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface SanitizedMyRating {
  readonly target_id: string;
  readonly edition: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly weighted_score: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface VerifiedSessionPayload {
  readonly sub: string;
  readonly email?: string;
  readonly emailVerified: true;
  readonly exp: number;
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

export interface ProofStandingRow {
  readonly edition: string;
  readonly target_id: string;
  readonly cycle_year: number;
  readonly display_range: string;
  readonly proof_percentile: number;
  readonly published_at: string;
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
  readonly gated_count: number;
  readonly collecting_count: number;
}

export interface PublicProofStanding {
  readonly target_id: string;
  readonly edition: string;
  readonly cycle_year: number;
  readonly display_range: string;
  readonly percentile: number;
  readonly verified: true;
  readonly published_at: string;
}

export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeBase64Url(input: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  try {
    return atob(normalized + "=".repeat(padLen));
  } catch {
    return null;
  }
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function isValidSubjectKey(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(trimmed);
}

export async function verifySessionToken(
  token: string,
  secret: string | undefined,
  nowIso: string = new Date().toISOString(),
): Promise<VerifiedSessionPayload | null> {
  const cleanSecret = secret?.trim() ?? "";
  if (cleanSecret.length === 0) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, signatureHex] = parts;
  if (!payloadB64 || !signatureHex || !/^[a-f0-9]{64}$/i.test(signatureHex)) return null;

  const expectedHex = await hmacSha256Hex(cleanSecret, payloadB64);
  if (!constantTimeEquals(expectedHex, signatureHex.toLowerCase())) return null;

  const rawJson = decodeBase64Url(payloadB64);
  if (!rawJson) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const rec = parsed as Record<string, unknown>;
  if (rec["emailVerified"] !== true) return null;
  const exp = rec["exp"];
  const nowSec = Date.parse(nowIso) / 1000;
  if (typeof exp !== "number" || !Number.isFinite(exp) || !Number.isFinite(nowSec) || exp <= nowSec) {
    return null;
  }
  if (!isValidSubjectKey(rec["sub"])) return null;
  const sub = rec["sub"].trim();

  let normalizedEmail: string | undefined;
  if (rec["email"] !== undefined) {
    try {
      normalizedEmail = validateEmail(rec["email"]);
    } catch {
      return null;
    }
  }

  return {
    sub,
    ...(normalizedEmail ? { email: normalizedEmail } : {}),
    emailVerified: true,
    exp,
  };
}

export async function hashAccountSubject(sub: string): Promise<string> {
  if (!isValidSubjectKey(sub)) {
    throw new Error("invalid account subject ID");
  }
  return sha256Hex(`venturus:rater:sub:${sub.trim()}`);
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

export function validateEmail(email: unknown): string {
  if (typeof email !== "string") throw new Error("email is required");
  const normalized = email.trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !EMAIL_RE.test(normalized)) {
    throw new Error("valid email is required");
  }
  return normalized;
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

function sanitizeMyRatingRow(row: MyRatingRow): SanitizedMyRating {
  const scores: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(row.scores_json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const key of Object.keys(INVESTOR_CRITERIA_WEIGHTS)) {
        const val = (parsed as Record<string, unknown>)[key];
        if (typeof val === "number" && Number.isFinite(val) && val >= RATING_MIN && val <= RATING_MAX) {
          scores[key] = val;
        }
      }
    }
  } catch {
    // Return empty scores map if stored JSON cannot be parsed.
  }
  return {
    target_id: row.target_id,
    edition: row.edition,
    scores,
    weighted_score: row.weighted_score,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getMyInvestorRating(
  db: D1Database,
  raterHash: string,
  targetId: string,
): Promise<SanitizedMyRating | null> {
  if (!SLUG_RE.test(targetId)) {
    throw new Error("invalid target_id");
  }
  const row = await db
    .prepare(
      `SELECT target_id, edition, scores_json, weighted_score, created_at, updated_at
       FROM verified_ratings
       WHERE target_id = ? AND rater_hash = ?`,
    )
    .bind(targetId, raterHash)
    .first<MyRatingRow>();
  return row ? sanitizeMyRatingRow(row) : null;
}

export async function listMyInvestorRatings(
  db: D1Database,
  raterHash: string,
): Promise<readonly SanitizedMyRating[]> {
  const res = await db
    .prepare(
      `SELECT target_id, edition, scores_json, weighted_score, created_at, updated_at
       FROM verified_ratings
       WHERE rater_hash = ?
       ORDER BY updated_at DESC, target_id ASC`,
    )
    .bind(raterHash)
    .all<MyRatingRow>();
  return (res.results ?? []).map((row) => sanitizeMyRatingRow(row));
}

export async function upsertVerifiedRating(
  db: D1Database,
  input: {
    readonly edition: string;
    readonly targetId: string;
    readonly raterHash: string;
    readonly scores: unknown;
    readonly nowIso?: string;
  },
): Promise<{ readonly weightedScore: number; readonly updated: boolean }> {
  if (!SLUG_RE.test(input.edition) || !SLUG_RE.test(input.targetId)) {
    throw new Error("invalid edition or targetId");
  }
  if (!/^[a-f0-9]{64}$/.test(input.raterHash)) {
    throw new Error("raterHash must be a 64-char hex digest");
  }
  const weightedScore = computeWeightedCriteriaScore(input.scores);
  const nowIso = input.nowIso ?? new Date().toISOString();
  const scoresJson = JSON.stringify(input.scores);

  const existing = await db
    .prepare("SELECT id FROM verified_ratings WHERE target_id = ? AND rater_hash = ?")
    .bind(input.targetId, input.raterHash)
    .first<{ id: number }>();

  await db
    .prepare(
      `INSERT INTO verified_ratings (created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(target_id, rater_hash)
       DO UPDATE SET edition = excluded.edition, updated_at = excluded.updated_at, scores_json = excluded.scores_json, weighted_score = excluded.weighted_score`,
    )
    .bind(nowIso, nowIso, input.edition, input.targetId, input.raterHash, scoresJson, weightedScore)
    .run();

  return { weightedScore, updated: existing !== null };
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
    .prepare("SELECT target_id, scores_json, weighted_score, updated_at FROM verified_ratings")
    .all<VerifiedRatingRow>();

  const rows = result.results ?? [];
  const grouped = new Map<string, VerifiedRatingRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.target_id) ?? [];
    list.push(row);
    grouped.set(row.target_id, list);
  }

  const entries: PublicKarmaEntry[] = [];
  let gatedCount = 0;
  let collectingCount = 0;

  for (const [targetId, targetRows] of grouped.entries()) {
    if (targetRows.length < RATING_MIN_PUBLIC) {
      collectingCount += 1;
      continue;
    }
    const decayedInputs = targetRows.map((row) => {
      const updatedMs = Date.parse(row.updated_at);
      const monthsAgo = Number.isFinite(updatedMs) ? Math.max(0, (nowMs - updatedMs) / MS_PER_MONTH) : 0;
      return { score: row.weighted_score, monthsAgo };
    });
    const summary = decayedWeightedSummary(decayedInputs, DECAY_HALF_LIFE_MONTHS);
    if (summary === null) continue;
    const smoothed = roundRating(
      bayesianScore(summary.mean, summary.effectiveCount, BAYESIAN_SHRINKAGE_M, BAYESIAN_PRIOR_MEAN),
    );
    const tier = tierForScore(smoothed);
    if (!isTierPublic(tier, targetRows.length, mode, RATING_MIN_PUBLIC)) {
      gatedCount += 1;
      continue;
    }
    const latest = targetRows.reduce((best, cur) => (cur.updated_at > best.updated_at ? cur : best), targetRows[0]!);
    entries.push({
      target_id: targetId,
      ratings_count: targetRows.length,
      weighted_score: roundRating(summary.mean),
      bayesian_score: smoothed,
      tier: { id: tier.id, label: tier.label, tone: tier.tone },
      updated_at: latest.updated_at,
    });
  }

  entries.sort((a, b) => b.bayesian_score - a.bayesian_score || a.target_id.localeCompare(b.target_id, "en"));

  return {
    edition,
    visibility_mode: mode,
    min_ratings: RATING_MIN_PUBLIC,
    entries,
    gated_count: gatedCount,
    collecting_count: collectingCount,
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
  const publishedDate = new Date(publishedAtIso);
  const cycleYear = publishedDate.getUTCFullYear();

  const rawResult = await db
    .prepare(
      `SELECT id, edition, target_id, verified_usd, colorado_only, verified, published_at, purge_after
       FROM proof_vault_submissions
       WHERE edition = ? AND colorado_only = 1`,
    )
    .bind(edition)
    .all<ProofVaultRow>();

  const totalsByTarget = new Map<string, number>();
  for (const row of rawResult.results ?? []) {
    totalsByTarget.set(row.target_id, (totalsByTarget.get(row.target_id) ?? 0) + row.verified_usd);
  }

  const sorted = [...totalsByTarget.entries()].sort(
    ([aId, aUsd], [bId, bUsd]) => bUsd - aUsd || aId.localeCompare(bId, "en"),
  );
  const total = sorted.length;

  const statements: D1PreparedStatement[] = sorted.map(([targetId, totalUsd]) => {
    const firstTie = sorted.findIndex(([, usd]) => usd === totalUsd);
    const percentile = total <= 1 ? 100 : Math.round(((total - 1 - firstTie) / (total - 1)) * 100);
    const displayRange = formatProofRangeUsd(totalUsd);
    return db
      .prepare(
        `INSERT INTO proof_standings (edition, target_id, cycle_year, display_range, proof_percentile, published_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(edition, target_id)
         DO UPDATE SET cycle_year = excluded.cycle_year, display_range = excluded.display_range, proof_percentile = excluded.proof_percentile, published_at = excluded.published_at`,
      )
      .bind(edition, targetId, cycleYear, displayRange, percentile, publishedAtIso);
  });

  statements.push(
    db
      .prepare(
        `UPDATE proof_vault_submissions
         SET verified = 1, published_at = ?, purge_after = ?
         WHERE edition = ? AND colorado_only = 1`,
      )
      .bind(publishedAtIso, purgeAfter, edition),
  );

  await db.batch(statements);
  return { purgeAfter, publishedCount: sorted.length };
}

export async function listPublicProofStandings(
  db: D1Database,
  edition: string,
): Promise<readonly PublicProofStanding[]> {
  const res = await db
    .prepare(
      `SELECT edition, target_id, cycle_year, display_range, proof_percentile, published_at
       FROM proof_standings
       WHERE edition = ?
       ORDER BY proof_percentile DESC, target_id ASC`,
    )
    .bind(edition)
    .all<ProofStandingRow>();

  return (res.results ?? []).map((row) => ({
    target_id: row.target_id,
    edition: row.edition,
    cycle_year: row.cycle_year,
    display_range: row.display_range,
    percentile: row.proof_percentile,
    verified: true,
    published_at: row.published_at,
  }));
}

export async function purgeExpiredProofVault(
  db: D1Database,
  nowIso: string = new Date().toISOString(),
  defaultPurgeDays = RAW_PROOF_PURGE_DAYS,
): Promise<{ readonly purgedCount: number }> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    throw new Error("nowIso must be a valid ISO timestamp");
  }
  const fallbackPublishedCutoff = new Date(nowMs - defaultPurgeDays * MS_PER_DAY).toISOString();
  const res = await db
    .prepare(
      `DELETE FROM proof_vault_submissions
       WHERE (purge_after IS NOT NULL AND purge_after <= ?)
          OR (purge_after IS NULL AND published_at IS NOT NULL AND published_at <= ?)`,
    )
    .bind(nowIso, fallbackPublishedCutoff)
    .run();
  return { purgedCount: res.meta?.changes ?? 0 };
}
