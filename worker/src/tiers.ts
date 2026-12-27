// Investor Leaderboard 5-tier Karma rubric, Bayesian shrinkage, 24-month recency decay, and 90-day Proof Vault helpers.

export const RATING_MIN = 1;
export const RATING_MAX = 5;
export const RATING_MIN_PUBLIC = 5;
export const BAYESIAN_SHRINKAGE_M = 10;
export const BAYESIAN_PRIOR_MEAN = 3.0;
export const DECAY_HALF_LIFE_MONTHS = 24;
export const DEFAULT_VISIBILITY_MODE = "top-public" as const;
export const RAW_PROOF_PURGE_DAYS = 90;

const MS_PER_DAY = 86_400_000;

export type VisibilityMode = "top-public" | "full-public";

export interface KarmaTier {
  readonly id: string;
  readonly label: string;
  readonly mascot: "titan" | "dwarf" | "gnome" | "gremlin" | "goblin";
  readonly min: number;
  readonly max: number;
  readonly tone: "positive" | "neutral" | "caution";
  readonly publicDefault: boolean;
}

export const KARMA_TIERS: readonly KarmaTier[] = [
  { id: "peak-backer", label: "Backer Titan", mascot: "titan", min: 4.3, max: 5.0, tone: "positive", publicDefault: true },
  { id: "basecamp-ally", label: "Ally Dwarf", mascot: "dwarf", min: 3.6, max: 4.29, tone: "positive", publicDefault: true },
  { id: "trail-partner", label: "Partner Gnome", mascot: "gnome", min: 2.8, max: 3.59, tone: "neutral", publicDefault: true },
  { id: "rocky-path", label: "Slow-Walk Gremlin", mascot: "gremlin", min: 2.0, max: 2.79, tone: "caution", publicDefault: false },
  { id: "greedy-goblin", label: "Greedy Goblin", mascot: "goblin", min: 1.0, max: 1.99, tone: "caution", publicDefault: false },
];

export const RATING_TIERS = KARMA_TIERS;

export function roundRating(value: number): number {
  return Math.round(value * 100) / 100;
}

export function tierForScore(score: number): KarmaTier {
  if (!Number.isFinite(score) || score < RATING_MIN || score > RATING_MAX) {
    throw new Error("score must be between 1 and 5");
  }
  if (score >= 4.3) return KARMA_TIERS[0]!;
  if (score >= 3.6) return KARMA_TIERS[1]!;
  if (score >= 2.8) return KARMA_TIERS[2]!;
  if (score >= 2.0) return KARMA_TIERS[3]!;
  return KARMA_TIERS[4]!;
}

export function recencyDecayWeight(monthsAgo: number, halfLifeMonths = DECAY_HALF_LIFE_MONTHS): number {
  if (!Number.isFinite(monthsAgo) || monthsAgo < 0) throw new Error("monthsAgo must be nonnegative");
  if (!Number.isFinite(halfLifeMonths) || halfLifeMonths <= 0) throw new Error("halfLifeMonths must be positive");
  return Math.pow(0.5, monthsAgo / halfLifeMonths);
}

export function decayedWeightedSummary(
  entries: ReadonlyArray<{ score: number; monthsAgo: number }>,
  halfLifeMonths = DECAY_HALF_LIFE_MONTHS,
): { readonly mean: number; readonly effectiveCount: number } | null {
  if (entries.length === 0) return null;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.score) || entry.score < RATING_MIN || entry.score > RATING_MAX) {
      throw new Error("rating out of range");
    }
    const weight = recencyDecayWeight(entry.monthsAgo, halfLifeMonths);
    weightedSum += entry.score * weight;
    totalWeight += weight;
  }
  if (totalWeight <= 0) return null;
  return { mean: weightedSum / totalWeight, effectiveCount: totalWeight };
}

export function decayedWeightedMean(
  entries: ReadonlyArray<{ score: number; monthsAgo: number }>,
  halfLifeMonths = DECAY_HALF_LIFE_MONTHS,
): number | null {
  return decayedWeightedSummary(entries, halfLifeMonths)?.mean ?? null;
}

export function bayesianScore(
  rawAvg: number,
  effectiveCount: number,
  m = BAYESIAN_SHRINKAGE_M,
  prior = BAYESIAN_PRIOR_MEAN,
): number {
  if (!Number.isFinite(rawAvg) || !Number.isFinite(effectiveCount) || effectiveCount < 0) {
    throw new Error("invalid rating summary");
  }
  if (!Number.isInteger(m) || m <= 0 || prior < RATING_MIN || prior > RATING_MAX) {
    throw new Error("invalid Bayesian parameters");
  }
  return (effectiveCount * rawAvg + m * prior) / (effectiveCount + m);
}

export function isTierPublic(
  tier: KarmaTier,
  ratingsCount: number,
  mode: VisibilityMode = DEFAULT_VISIBILITY_MODE,
  minPublicRatings = RATING_MIN_PUBLIC,
): boolean {
  if (!Number.isInteger(ratingsCount) || ratingsCount < minPublicRatings) return false;
  return mode === "full-public" || tier.publicDefault;
}

export function formatProofRangeUsd(amountUsd: number): string {
  if (!Number.isFinite(amountUsd) || amountUsd < 0) throw new Error("amountUsd must be nonnegative");
  if (amountUsd < 10_000) return "Under $10K";
  if (amountUsd < 200_000) return "$10K to $200K";
  if (amountUsd < 1_000_000) return "$200K to $1M";
  if (amountUsd < 10_000_000) return "$1M to $10M";
  if (amountUsd < 100_000_000) return "$10M to $100M";
  return "$100M+";
}

export function computePurgeTimestamp(publishedAtIso: string, purgeDays = RAW_PROOF_PURGE_DAYS): string {
  const ms = Date.parse(publishedAtIso);
  if (!Number.isFinite(ms)) throw new Error("publishedAtIso must be a valid ISO timestamp");
  if (!Number.isInteger(purgeDays) || purgeDays <= 0) throw new Error("purgeDays must be a positive integer");
  return new Date(ms + purgeDays * MS_PER_DAY).toISOString();
}
