#!/usr/bin/env node
// Unit tests for the Venturus Cloudflare Worker: HTML UI, dual-spec /mcp, one-click D1 rating tokens,
// 5-tier rubric with 24-month effective decay, materialized Proof bands + 90-day raw purge, and privacy guards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import type { InvestorDirectoryBundle } from "../../mcp/core.ts";
import {
  listPublicKarmaStandings,
  purgeExpiredProofVault,
  sha256Hex,
  upsertVerifiedRating,
  type D1Database,
  type D1PreparedStatement,
  type D1Result,
} from "../src/db.ts";
import { createWorkerApp, type StatsBundle } from "../src/index.ts";
import {
  computePurgeTimestamp,
  formatProofRangeUsd,
  isTierPublic,
  recencyDecayWeight,
  tierForScore,
} from "../src/tiers.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const distInvestors = JSON.parse(readFileSync(path.join(root, "dist/investors.json"), "utf8")) as InvestorDirectoryBundle;
const distStats = JSON.parse(readFileSync(path.join(root, "dist/stats.json"), "utf8")) as StatsBundle;

interface TokenStoredRow {
  id: number;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  edition: string;
  target_id: string;
  rater_hash: string;
  token_hash: string;
  scores_json: string;
  weighted_score: number;
}

interface RatingStoredRow {
  id: number;
  created_at: string;
  updated_at: string;
  edition: string;
  target_id: string;
  rater_hash: string;
  scores_json: string;
  weighted_score: number;
}

interface ProofStoredRow {
  id: number;
  created_at: string;
  edition: string;
  target_id: string;
  verified_usd: number;
  colorado_only: number;
  verified: number;
  published_at: string | null;
  purge_after: string | null;
}

interface StandingStoredRow {
  id: number;
  edition: string;
  target_id: string;
  cycle_year: number;
  display_range: string;
  proof_percentile: number;
  published_at: string;
}

function createMockD1(): D1Database & {
  tokens: TokenStoredRow[];
  ratings: RatingStoredRow[];
  proofVault: ProofStoredRow[];
  proofStandings: StandingStoredRow[];
} {
  const tokens: TokenStoredRow[] = [];
  const ratings: RatingStoredRow[] = [];
  const proofVault: ProofStoredRow[] = [];
  const proofStandings: StandingStoredRow[] = [];
  let nextTokenId = 1;
  let nextRatingId = 1;
  let nextProofId = 1;
  let nextStandingId = 1;

  function makeStmt(query: string, params: unknown[] = []): D1PreparedStatement {
    const normalized = query.replace(/\s+/g, " ").trim();
    return {
      bind(...values: unknown[]): D1PreparedStatement {
        return makeStmt(query, values);
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        if (normalized.startsWith("SELECT id, created_at, expires_at, used_at, edition, target_id, rater_hash, token_hash, scores_json, weighted_score FROM rating_tokens")) {
          const tokenHash = String(params[0]);
          const rows = tokens.filter((t) => t.token_hash === tokenHash) as unknown as T[];
          return { success: true, results: rows };
        }
        if (normalized.startsWith("SELECT target_id, scores_json, weighted_score, updated_at FROM verified_ratings")) {
          const edition = String(params[0]);
          const rows = ratings.filter((r) => r.edition === edition) as unknown as T[];
          return { success: true, results: rows };
        }
        if (normalized.startsWith("SELECT id, edition, target_id, verified_usd, colorado_only, verified, published_at, purge_after FROM proof_vault_submissions")) {
          const edition = String(params[0]);
          const rows = proofVault.filter((r) => r.edition === edition && r.colorado_only === 1) as unknown as T[];
          return { success: true, results: rows };
        }
        if (normalized.startsWith("SELECT edition, target_id, cycle_year, display_range, proof_percentile, published_at FROM proof_standings")) {
          const edition = String(params[0]);
          const rows = proofStandings
            .filter((r) => r.edition === edition)
            .sort((a, b) => b.proof_percentile - a.proof_percentile || a.target_id.localeCompare(b.target_id, "en")) as unknown as T[];
          return { success: true, results: rows };
        }
        throw new Error(`Unsupported mock D1 all query: ${normalized}`);
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        const res = await this.all<T>();
        return res.results?.[0] ?? null;
      },
      async run(): Promise<D1Result> {
        if (normalized.startsWith("INSERT INTO rating_tokens")) {
          const [createdAt, expiresAt, edition, targetId, raterHash, tokenHash, scoresJson, weightedScore] = params;
          tokens.push({
            id: nextTokenId++,
            created_at: String(createdAt),
            expires_at: String(expiresAt),
            used_at: null,
            edition: String(edition),
            target_id: String(targetId),
            rater_hash: String(raterHash),
            token_hash: String(tokenHash),
            scores_json: String(scoresJson),
            weighted_score: Number(weightedScore),
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith("DELETE FROM rating_tokens")) {
          const tokenHash = String(params[0]);
          const before = tokens.length;
          for (let i = tokens.length - 1; i >= 0; i -= 1) {
            if (tokens[i]!.token_hash === tokenHash) tokens.splice(i, 1);
          }
          return { success: true, meta: { changes: before - tokens.length } };
        }
        if (normalized.startsWith("UPDATE rating_tokens SET used_at")) {
          const [usedAt, tokenHash, nowCutoff] = params;
          let changes = 0;
          for (const t of tokens) {
            if (t.token_hash === String(tokenHash) && t.used_at === null && t.expires_at > String(nowCutoff)) {
              t.used_at = String(usedAt);
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith("INSERT INTO verified_ratings (created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score) SELECT")) {
          const [createdAt, updatedAt, tokenHash, nowCutoff] = params;
          const t = tokens.find(
            (row) => row.token_hash === String(tokenHash) && row.used_at === null && row.expires_at > String(nowCutoff),
          );
          if (!t) return { success: true, meta: { changes: 0 } };
          const existing = ratings.find(
            (r) => r.edition === t.edition && r.target_id === t.target_id && r.rater_hash === t.rater_hash,
          );
          if (existing) {
            existing.updated_at = String(updatedAt);
            existing.scores_json = t.scores_json;
            existing.weighted_score = t.weighted_score;
          } else {
            ratings.push({
              id: nextRatingId++,
              created_at: String(createdAt),
              updated_at: String(updatedAt),
              edition: t.edition,
              target_id: t.target_id,
              rater_hash: t.rater_hash,
              scores_json: t.scores_json,
              weighted_score: t.weighted_score,
            });
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith("INSERT INTO verified_ratings")) {
          const [createdAt, updatedAt, edition, targetId, raterHash, scoresJson, weightedScore] = params;
          const existing = ratings.find(
            (r) => r.edition === edition && r.target_id === targetId && r.rater_hash === raterHash,
          );
          if (existing) {
            existing.updated_at = String(updatedAt);
            existing.scores_json = String(scoresJson);
            existing.weighted_score = Number(weightedScore);
          } else {
            ratings.push({
              id: nextRatingId++,
              created_at: String(createdAt),
              updated_at: String(updatedAt),
              edition: String(edition),
              target_id: String(targetId),
              rater_hash: String(raterHash),
              scores_json: String(scoresJson),
              weighted_score: Number(weightedScore),
            });
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith("INSERT INTO proof_vault_submissions")) {
          const [createdAt, edition, targetId, verifiedUsd] = params;
          proofVault.push({
            id: nextProofId++,
            created_at: String(createdAt),
            edition: String(edition),
            target_id: String(targetId),
            verified_usd: Number(verifiedUsd),
            colorado_only: 1,
            verified: 0,
            published_at: null,
            purge_after: null,
          });
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith("INSERT INTO proof_standings")) {
          const [edition, targetId, cycleYear, displayRange, percentile, publishedAt] = params;
          const existing = proofStandings.find((s) => s.edition === edition && s.target_id === targetId);
          if (existing) {
            existing.cycle_year = Number(cycleYear);
            existing.display_range = String(displayRange);
            existing.proof_percentile = Number(percentile);
            existing.published_at = String(publishedAt);
          } else {
            proofStandings.push({
              id: nextStandingId++,
              edition: String(edition),
              target_id: String(targetId),
              cycle_year: Number(cycleYear),
              display_range: String(displayRange),
              proof_percentile: Number(percentile),
              published_at: String(publishedAt),
            });
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (normalized.startsWith("UPDATE proof_vault_submissions")) {
          const [publishedAt, purgeAfter, edition] = params;
          let changes = 0;
          for (const row of proofVault) {
            if (row.edition === edition && row.colorado_only === 1) {
              row.verified = 1;
              row.published_at = String(publishedAt);
              row.purge_after = String(purgeAfter);
              changes += 1;
            }
          }
          return { success: true, meta: { changes } };
        }
        if (normalized.startsWith("DELETE FROM proof_vault_submissions")) {
          const [nowCutoff, fallbackPublishedCutoff] = params;
          const before = proofVault.length;
          for (let i = proofVault.length - 1; i >= 0; i -= 1) {
            const row = proofVault[i]!;
            const expiredByPurgeAfter = row.purge_after !== null && row.purge_after <= String(nowCutoff);
            const expiredByFallback =
              row.purge_after === null &&
              row.published_at !== null &&
              row.published_at <= String(fallbackPublishedCutoff);
            if (expiredByPurgeAfter || expiredByFallback) {
              proofVault.splice(i, 1);
            }
          }
          return { success: true, meta: { changes: before - proofVault.length } };
        }
        throw new Error(`Unsupported mock D1 run query: ${normalized}`);
      },
    };
  }

  return {
    tokens,
    ratings,
    proofVault,
    proofStandings,
    prepare(query: string): D1PreparedStatement {
      return makeStmt(query);
    },
    async batch(statements: readonly D1PreparedStatement[]): Promise<D1Result[]> {
      const results: D1Result[] = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  };
}

function makeScores(score: number): Record<string, number> {
  return {
    founder_friendliness: score,
    process_speed: score,
    post_invest_support: score,
    colorado_commitment: score,
    domain_insight: score,
    follow_on_network: score,
    communication_trust: score,
  };
}

test("worker renders directory UI, serves JSON feeds, RFC 9728 metadata, and CORS", async () => {
  const app = createWorkerApp(distInvestors, distStats);
  const html = await (await app.fetch(new Request("https://venturus.example.com/"))).text();
  assert.match(html, /Colorado Investor Leaderboard/);
  assert.match(html, /Venturus is a Hero Agent run by Colorado Startups\. It is read-only, powered by AI/);
  assert.match(html, /90-day purge/);
  assert.equal((html.match(/id="rate-karma"/g) ?? []).length, 1);
  assert.ok(html.includes('data-quest-key="karma-investors"'));
  assert.ok(html.includes('data-member-quest-id="karma_investors"'));
  assert.ok(html.includes('data-fast-path="verified-member"'));
  assert.ok(html.includes("https://coloradostartups.org/investors/rate/#rate-karma"));

  const invRes = await app.fetch(new Request("https://venturus.example.com/investors.json"));
  assert.equal(invRes.status, 200);
  const payload = (await invRes.json()) as InvestorDirectoryBundle;
  assert.ok(Array.isArray(payload.investors) && payload.investors.length >= 42);

  assert.equal((await app.fetch(new Request("https://venturus.example.com/stats.json"))).status, 200);
  assert.equal((await app.fetch(new Request("https://venturus.example.com/rubric/tracks.json"))).status, 200);

  const rfcRes = await app.fetch(
    new Request("https://venturus.example.com/.well-known/oauth-protected-resource"),
  );
  assert.equal(rfcRes.status, 200);
  const rfcBody = (await rfcRes.json()) as { resource: string; scopes_supported: string[] };
  assert.equal(rfcBody.resource, "https://venturus.example.com/mcp/venturus");
  assert.deepEqual(rfcBody.scopes_supported, ["mcp:read"]);

  const sseRes = await app.fetch(
    new Request("https://venturus.example.com/mcp", { headers: { Accept: "text/event-stream" } }),
  );
  assert.equal(sseRes.status, 405);

  const optRes = await app.fetch(new Request("https://venturus.example.com/mcp/venturus", { method: "OPTIONS" }));
  assert.equal(optRes.status, 204);
  const allowHeaders = optRes.headers.get("Access-Control-Allow-Headers") ?? "";
  assert.match(allowHeaders, /MCP-Protocol-Version/);
  assert.match(allowHeaders, /Mcp-Method/);
  assert.match(allowHeaders, /Mcp-Name/);
});

test("worker handles dual-spec Streamable HTTP /mcp and /mcp/venturus (2026-07-28 + 2025-06-18)", async () => {
  const app = createWorkerApp(distInvestors, distStats);
  const disc = await app.fetch(new Request("https://venturus.example.com/mcp/venturus"));
  assert.equal(disc.status, 200);
  const discJson = (await disc.json()) as { id: string; protocols: string[] };
  assert.equal(discJson.id, "io.github.Colorado-Startups/venturus");
  assert.ok(discJson.protocols.includes("2026-07-28"));
  assert.ok(discJson.protocols.includes("2025-06-18"));

  const discoverRpc = await app.fetch(
    new Request("https://venturus.example.com/mcp/venturus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
    }),
  );
  assert.equal(discoverRpc.status, 200);
  const discoverBody = (await discoverRpc.json()) as { result: { supportedVersions: string[]; serverInfo: { id: string } } };
  assert.ok(discoverBody.result.supportedVersions.includes("2026-07-28"));
  assert.equal(discoverBody.result.serverInfo.id, "io.github.Colorado-Startups/venturus");

  const initRpc = await app.fetch(
    new Request("https://venturus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    }),
  );
  assert.equal(initRpc.status, 200);
  const initBody = (await initRpc.json()) as { result: { protocolVersion: string } };
  assert.equal(initBody.result.protocolVersion, "2025-06-18");

  const toolsRpc = await app.fetch(
    new Request("https://venturus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    }),
  );
  assert.equal(toolsRpc.status, 200);
  const toolsBody = (await toolsRpc.json()) as { result: { tools: unknown[] } };
  assert.equal(toolsBody.result.tools.length, 5);
});

test("ratings require fail-closed Turnstile, mailer webhook + rollback, and one-click token confirmation before DB insert", async () => {
  const db = createMockD1();
  const sentUrls: string[] = [];
  let mailShouldFail = false;

  const app = createWorkerApp(distInvestors, distStats, undefined, {
    verifyTurnstile: async (token) => token === "valid-turnstile",
    sendEmail: async ({ confirmUrl }) => {
      if (mailShouldFail) return false;
      sentUrls.push(confirmUrl);
      return true;
    },
  });

  const env = {
    DB: db,
    TURNSTILE_SECRET: "test-secret",
    RATER_SALT: "test-salt",
    MAILER_WEBHOOK_URL: "https://mailer.example.invalid/send",
    PROOF_ADMIN_TOKEN: "admin-token",
  };

  // Fail closed when Mailer/Turnstile config is absent.
  const unconfigured = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        email: "founder@example.com",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    { DB: db, RATER_SALT: "test-salt", TURNSTILE_SECRET: "test-secret" },
  );
  assert.equal(unconfigured.status, 503);

  // Fail closed 403 on bad Turnstile.
  const badHuman = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        email: "founder@example.com",
        turnstile_token: "bad-token",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(badHuman.status, 403);
  assert.equal(db.tokens.length, 0);

  // Rollback pending token if mailer fails.
  mailShouldFail = true;
  const mailFailRes = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        email: "founder@example.com",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(mailFailRes.status, 503);
  assert.equal(db.tokens.length, 0);
  mailShouldFail = false;

  // Submit 5 ratings; verify none enter verified_ratings until one-click token confirmation.
  for (let i = 0; i < 5; i += 1) {
    const postRes = await app.fetch(
      new Request("https://venturus.example.com/api/ratings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target_id: "access-venture-partners",
          email: `founder-${i}@example.com`,
          turnstile_token: "valid-turnstile",
          scores: makeScores(5),
        }),
      }),
      env,
    );
    assert.equal(postRes.status, 202);
    const postBody = (await postRes.json()) as {
      status: string;
      token?: string;
      rate_anchor: string;
      quest_key: string;
      member_quest_id: string;
    };
    assert.equal(postBody.status, "verification_sent");
    assert.equal(postBody.token, undefined);
    assert.equal(postBody.rate_anchor, "#rate-karma");
    assert.equal(postBody.quest_key, "karma-investors");
    assert.equal(postBody.member_quest_id, "karma_investors");
  }
  assert.equal(db.ratings.length, 0);
  assert.equal(sentUrls.length, 5);

  // Confirm first 4 -> quorum not reached yet.
  for (let i = 0; i < 4; i += 1) {
    const confirmRes = await app.fetch(new Request(sentUrls[i]!), env);
    assert.equal(confirmRes.status, 200);
  }
  assert.equal(db.ratings.length, 4);
  assert.ok(db.ratings.every((r) => !r.rater_hash.includes("@") && /^[a-f0-9]{64}$/.test(r.rater_hash)));

  const beforeQuorum = (await (
    await app.fetch(new Request("https://venturus.example.com/api/karma"), env)
  ).json()) as Record<string, unknown>;
  assert.equal((beforeQuorum.entries as unknown[]).length, 0);
  assert.equal(beforeQuorum.collecting_count, 1);
  assert.equal(Object.hasOwn(beforeQuorum, "gated_target_ids"), false);
  assert.equal(Object.hasOwn(beforeQuorum, "collecting_target_ids"), false);

  // Confirm 5th rating and verify replay is rejected (409).
  const fifthRes = await app.fetch(new Request(sentUrls[4]!), env);
  assert.equal(fifthRes.status, 200);
  const replayRes = await app.fetch(new Request(sentUrls[4]!), env);
  assert.equal(replayRes.status, 409);

  // Expired token rejected with 410.
  const expiredToken = "expired-test-token-value";
  db.tokens.push({
    id: 999,
    created_at: "2026-01-01T00:00:00Z",
    expires_at: "2026-01-01T00:30:00Z",
    used_at: null,
    edition: "2026-directory",
    target_id: "access-venture-partners",
    rater_hash: "a".repeat(64),
    token_hash: await sha256Hex(expiredToken),
    scores_json: JSON.stringify(makeScores(5)),
    weighted_score: 5,
  });
  const expiredRes = await app.fetch(
    new Request(`https://venturus.example.com/api/ratings?token=${expiredToken}`),
    env,
  );
  assert.equal(expiredRes.status, 410);

  // Confirm /api/karma AND remote /mcp investor_fan_favorites both return the published standing.
  const afterQuorum = (await (
    await app.fetch(new Request("https://venturus.example.com/api/karma"), env)
  ).json()) as {
    entries: Array<{ target_id: string; bayesian_score: number; tier: { id: string } }>;
    gated_count: number;
  };
  assert.equal(afterQuorum.entries.length, 1);
  assert.equal(afterQuorum.entries[0]?.target_id, "access-venture-partners");
  assert.equal(afterQuorum.entries[0]?.tier.id, "basecamp-ally");

  const mcpFavRes = await app.fetch(
    new Request("https://venturus.example.com/mcp/venturus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "investor_fan_favorites", arguments: {} },
      }),
    }),
    env,
  );
  const mcpFavBody = (await mcpFavRes.json()) as { result: { content: Array<{ text: string }> } };
  const mcpFavData = JSON.parse(mcpFavBody.result.content[0]!.text) as { entries: Array<{ target_id: string }> };
  assert.equal(mcpFavData.entries.length, 1);
  assert.equal(mcpFavData.entries[0]?.target_id, "access-venture-partners");
});

test("5-tier rubric, 24-month effective Bayesian decay, and privacy-preserving gated_count", async () => {
  assert.equal(tierForScore(4.6).id, "peak-backer");
  assert.equal(tierForScore(2.2).id, "rocky-path");
  assert.equal(recencyDecayWeight(24), 0.5);
  assert.equal(isTierPublic(tierForScore(4.6), 4), false);
  assert.equal(isTierPublic(tierForScore(4.6), 5), true);
  assert.equal(isTierPublic(tierForScore(2.2), 10, "top-public"), false);
  assert.equal(isTierPublic(tierForScore(2.2), 10, "full-public"), true);

  const db = createMockD1();
  for (let i = 0; i < 5; i += 1) {
    await upsertVerifiedRating(db, {
      edition: "2026-directory",
      targetId: "access-venture-partners",
      raterHash: `${String(i).padStart(64, "a")}`,
      scores: makeScores(5),
      nowIso: "2026-12-01T00:00:00Z",
    });
  }
  const fresh = await listPublicKarmaStandings(db, "2026-directory", {
    nowIso: "2026-12-01T00:00:00Z",
  });
  // Four years later, decayed effective count drops from 5.0 to 1.25, pulling Bayesian score toward C=3.0.
  const aged = await listPublicKarmaStandings(db, "2026-directory", {
    nowIso: "2030-12-01T00:00:00Z",
  });
  assert.ok(aged.entries[0]!.bayesian_score < fresh.entries[0]!.bayesian_score);

  // Add 15 low ratings on another investor; verify top-public hides ID and only increments gated_count.
  for (let i = 0; i < 15; i += 1) {
    await upsertVerifiedRating(db, {
      edition: "2026-directory",
      targetId: "foundry-group",
      raterHash: `${String(i).padStart(64, "0")}`,
      scores: makeScores(1),
      nowIso: "2026-12-01T00:00:00Z",
    });
  }
  const app = createWorkerApp(distInvestors, distStats);
  const publicKarma = (await (
    await app.fetch(new Request("https://venturus.example.com/api/karma"), { DB: db })
  ).json()) as Record<string, unknown>;
  assert.equal(publicKarma.gated_count, 1);
  assert.equal(Object.hasOwn(publicKarma, "gated_target_ids"), false);
  assert.ok(!JSON.stringify(publicKarma).includes("foundry-group"));

  const fullPublic = await listPublicKarmaStandings(db, "2026-directory", {
    visibilityMode: "full-public",
    nowIso: "2026-12-12T00:00:00Z",
  });
  assert.equal(fullPublic.entries.some((e) => e.target_id === "foundry-group" && e.tier.id === "greedy-goblin"), true);
});

test("March/April Proof Vault materializes public ranges before 90-day raw purge, checks XSS, and redacts scheduled()", async () => {
  const db = createMockD1();
  const app = createWorkerApp(distInvestors, distStats);
  const env = {
    DB: db,
    PROOF_ADMIN_TOKEN: "top-secret",
    REBUILD_WEBHOOK_URL: "https://secret.example.invalid/token/do-not-log",
  };

  // Out-of-state rejected.
  const oosRes = await app.fetch(
    new Request("https://venturus.example.com/api/proof/intake", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer top-secret" },
      body: JSON.stringify({ target_id: "access-venture-partners", verified_usd: 5_000_000, colorado_only: false }),
    }),
    env,
  );
  assert.equal(oosRes.status, 400);

  // Qualifying Colorado-only March intake via Worker HTTP.
  const intakeRes = await app.fetch(
    new Request("https://venturus.example.com/api/proof/intake", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer top-secret" },
      body: JSON.stringify({ target_id: "access-venture-partners", verified_usd: 12_500_000, colorado_only: true }),
    }),
    env,
  );
  assert.equal(intakeRes.status, 201);

  // Unpublished submissions stay hidden from /api/proof.
  const prePub = (await (await app.fetch(new Request("https://venturus.example.com/api/proof"), env)).json()) as {
    entries: unknown[];
  };
  assert.equal(prePub.entries.length, 0);

  // Publish via Worker HTTP -> materializes proof_standings and sets 90-day purge_after.
  const pubRes = await app.fetch(
    new Request("https://venturus.example.com/api/proof/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer top-secret" },
      body: JSON.stringify({ edition: "2026-directory", published_at: "2026-04-05T00:00:00.000Z" }),
    }),
    env,
  );
  assert.equal(pubRes.status, 200);
  const pubBody = (await pubRes.json()) as { purgeAfter: string; publishedCount: number };
  assert.equal(pubBody.publishedCount, 1);
  assert.equal(pubBody.purgeAfter, computePurgeTimestamp("2026-04-05T00:00:00.000Z", 90));

  // Before expiry, nothing is purged.
  assert.equal((await purgeExpiredProofVault(db, "2026-06-01T00:00:00Z")).purgedCount, 0);

  // Scheduled cron at +96 days purges raw proof_vault_submissions without leaking webhook URL.
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (entry: unknown) => logs.push(String(entry));
  try {
    await app.scheduled(
      { cron: "0 6 * * 1", scheduledTime: Date.parse("2026-07-10T00:00:00Z") },
      env,
    );
  } finally {
    console.log = origLog;
  }
  assert.equal(logs.length, 1);
  assert.ok(!logs[0]!.includes("do-not-log"));
  assert.match(logs[0]!, /"purgedCount":1/);
  assert.equal(db.proofVault.length, 0);

  // Materialized public standings survive raw 90-day purge in /api/proof and remote /mcp top_deployers.
  const afterPurgeProof = (await (await app.fetch(new Request("https://venturus.example.com/api/proof"), env)).json()) as {
    status: string;
    entries: Array<{ target_id: string; display_range: string; verified_usd?: number }>;
  };
  assert.equal(afterPurgeProof.status, "published");
  assert.equal(afterPurgeProof.entries.length, 1);
  assert.equal(afterPurgeProof.entries[0]?.display_range, formatProofRangeUsd(12_500_000));
  assert.equal(Object.hasOwn(afterPurgeProof.entries[0]!, "verified_usd"), false);

  const mcpProofRes = await app.fetch(
    new Request("https://venturus.example.com/mcp/venturus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "top_deployers", arguments: {} },
      }),
    }),
    env,
  );
  const mcpProofBody = (await mcpProofRes.json()) as { result: { content: Array<{ text: string }> } };
  const mcpProofData = JSON.parse(mcpProofBody.result.content[0]!.text) as {
    status: string;
    entries: Array<{ target_id: string; display_range: string }>;
  };
  assert.equal(mcpProofData.status, "published");
  assert.equal(mcpProofData.entries.length, 1);
  assert.equal(mcpProofData.entries[0]?.display_range, "$10M to $100M");

  // Fallback purge when purge_after is NULL uses published_at + 90 days.
  db.proofVault.push({
    id: 50,
    created_at: "2026-03-01T00:00:00Z",
    edition: "2026-directory",
    target_id: "access-venture-partners",
    verified_usd: 100_000,
    colorado_only: 1,
    verified: 1,
    published_at: "2026-04-01T00:00:00.000Z",
    purge_after: null,
  });
  assert.equal((await purgeExpiredProofVault(db, "2026-07-05T00:00:00.000Z")).purgedCount, 1);

  // XSS guard on HTML directory page and unauthorized admin intake rejection.
  const xssApp = createWorkerApp(
    {
      edition: "2026-directory",
      kind: "honorees",
      investors: [
        {
          id: "xss-investor",
          name: "Unsafe Test",
          website: "javascript:alert(1)",
          hq_city: "Denver",
          investor_type: "vc",
          stages: ["seed"],
          sectors: ["software"],
          description: "Test entry.",
          sources: ["https://investor.example.com/"],
        },
      ],
    },
    {
      edition: "2026-directory",
      kind: "honorees",
      total: 1,
      by_type: { vc: 1 },
      tracks: ["colorado-capital-deployed", "fan-favorites"],
      fan_favorites_status: "collecting",
    },
  );
  const html = await (await xssApp.fetch(new Request("https://venturus.example.com/"))).text();
  assert.ok(!html.includes("javascript:alert(1)"));

  const unauthIntake = await xssApp.fetch(
    new Request("https://venturus.example.com/api/proof/intake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_id: "xss-investor", verified_usd: 100000, colorado_only: true }),
    }),
    env,
  );
  assert.equal(unauthIntake.status, 401);
});
