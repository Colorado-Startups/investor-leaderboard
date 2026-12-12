#!/usr/bin/env node
// Unit tests for the Venturus Cloudflare Worker: HTML UI, dual-spec /mcp, 5-tier rubric, 24m decay, D1 ratings, and 90-day Proof Vault purge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import type { InvestorDirectoryBundle } from "../../mcp/core.ts";
import {
  listPublicKarmaStandings,
  listPublicProofStandings,
  publishProofVaultEdition,
  purgeExpiredProofVault,
  submitProofVaultEntry,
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

interface RatingStoredRow {
  id: number;
  created_at: string;
  updated_at: string;
  edition: string;
  target_id: string;
  rater_hash: string;
  scores_json: string;
  weighted_score: number;
  note: string | null;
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

function createMockD1(): D1Database & { ratings: RatingStoredRow[]; proofVault: ProofStoredRow[] } {
  const ratings: RatingStoredRow[] = [];
  const proofVault: ProofStoredRow[] = [];
  let nextRatingId = 1;
  let nextProofId = 1;

  function makeStmt(query: string, params: unknown[] = []): D1PreparedStatement {
    const normalized = query.replace(/\s+/g, " ").trim();
    return {
      bind(...values: unknown[]): D1PreparedStatement {
        return makeStmt(query, values);
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        if (normalized.startsWith("SELECT target_id, scores_json, weighted_score, updated_at FROM verified_ratings")) {
          const edition = String(params[0]);
          const rows = ratings.filter((r) => r.edition === edition) as unknown as T[];
          return { success: true, results: rows };
        }
        if (normalized.startsWith("SELECT target_id, edition, verified_usd, published_at, purge_after FROM proof_vault_submissions")) {
          const edition = String(params[0]);
          const rows = proofVault.filter(
            (r) => r.edition === edition && r.verified === 1 && r.colorado_only === 1 && r.published_at !== null,
          ) as unknown as T[];
          return { success: true, results: rows };
        }
        throw new Error(`Unsupported mock D1 all query: ${normalized}`);
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        const res = await this.all<T>();
        return res.results?.[0] ?? null;
      },
      async run(): Promise<D1Result> {
        if (normalized.startsWith("INSERT INTO verified_ratings")) {
          const [createdAt, updatedAt, edition, targetId, raterHash, scoresJson, weightedScore, note] = params;
          const existing = ratings.find(
            (r) => r.edition === edition && r.target_id === targetId && r.rater_hash === raterHash,
          );
          if (existing) {
            existing.updated_at = String(updatedAt);
            existing.scores_json = String(scoresJson);
            existing.weighted_score = Number(weightedScore);
            existing.note = note === null ? null : String(note);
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
              note: note === null ? null : String(note),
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
          const cutoff = String(params[0]);
          const before = proofVault.length;
          for (let i = proofVault.length - 1; i >= 0; i -= 1) {
            const row = proofVault[i]!;
            if (row.purge_after !== null && row.purge_after <= cutoff) {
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
    ratings,
    proofVault,
    prepare(query: string): D1PreparedStatement {
      return makeStmt(query);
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
  assert.match(html, /Venturus is an AI agent run by Colorado Startups/);
  assert.match(html, /90-day purge/);
  assert.ok(!html.includes("\u2014") && !html.includes(" \u2013 "));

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

test("D1 ratings apply 5-tier rubric, 24-month recency decay, N >= 5 quorum, and top-public gating", async () => {
  assert.equal(tierForScore(4.6).id, "peak-backer");
  assert.equal(tierForScore(2.2).id, "rocky-path");
  assert.equal(recencyDecayWeight(24), 0.5);
  assert.equal(isTierPublic(tierForScore(4.6), 4), false);
  assert.equal(isTierPublic(tierForScore(4.6), 5), true);
  assert.equal(isTierPublic(tierForScore(2.2), 10, "top-public"), false);
  assert.equal(isTierPublic(tierForScore(2.2), 10, "full-public"), true);

  const db = createMockD1();
  const app = createWorkerApp(distInvestors, distStats, undefined, {
    verifyTurnstile: async (token) => token === "valid-turnstile",
  });
  const env = {
    DB: db,
    TURNSTILE_SECRET: "test-secret",
    RATER_SALT: "test-salt",
    PROOF_ADMIN_TOKEN: "admin-token",
  };

  for (let i = 0; i < 4; i += 1) {
    const res = await app.fetch(
      new Request("https://venturus.example.com/api/ratings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target_id: "access-venture-partners",
          rater_token: `founder-${i}@example.com`,
          turnstile_token: "valid-turnstile",
          scores: makeScores(5),
        }),
      }),
      env,
    );
    assert.equal(res.status, 201);
  }

  // Zero raw email addresses stored in D1.
  assert.ok(db.ratings.every((r) => !r.rater_hash.includes("@") && /^[a-f0-9]{64}$/.test(r.rater_hash)));

  const beforeQuorum = await (await app.fetch(new Request("https://venturus.example.com/api/karma"), env)).json() as {
    entries: unknown[];
    collecting_target_ids: string[];
  };
  assert.equal(beforeQuorum.entries.length, 0);
  assert.deepEqual(beforeQuorum.collecting_target_ids, ["access-venture-partners"]);

  const fifth = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        rater_token: "founder-4@example.com",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(fifth.status, 201);

  const afterQuorum = await (await app.fetch(new Request("https://venturus.example.com/api/karma"), env)).json() as {
    entries: Array<{ target_id: string; bayesian_score: number; tier: { id: string } }>;
  };
  assert.equal(afterQuorum.entries.length, 1);
  assert.equal(afterQuorum.entries[0]?.target_id, "access-venture-partners");
  assert.equal(afterQuorum.entries[0]?.tier.id, "basecamp-ally");

  // Add 15 low ratings on another investor so its Bayesian score drops into rocky-path (< 2.8) and gets gated in top-public.
  for (let i = 0; i < 15; i += 1) {
    await upsertVerifiedRating(db, {
      edition: "2026-directory",
      targetId: "foundry-group",
      raterHash: `${String(i).padStart(64, "0")}`,
      scores: makeScores(1),
      nowIso: "2026-12-01T00:00:00Z",
    });
  }
  const topPublic = await listPublicKarmaStandings(db, "2026-directory", {
    visibilityMode: "top-public",
    nowIso: "2026-12-12T00:00:00Z",
  });
  assert.deepEqual(topPublic.gated_target_ids, ["foundry-group"]);
  const fullPublic = await listPublicKarmaStandings(db, "2026-directory", {
    visibilityMode: "full-public",
    nowIso: "2026-12-12T00:00:00Z",
  });
  assert.equal(fullPublic.entries.some((e) => e.target_id === "foundry-group" && e.tier.id === "greedy-goblin"), true);
});

test("March/April Colorado-only Proof Vault enforces range-only output, 90-day purge, XSS guard, and redacted scheduled()", async () => {
  const db = createMockD1();
  await assert.rejects(
    () =>
      submitProofVaultEntry(db, {
        edition: "2026-directory",
        targetId: "access-venture-partners",
        verifiedUsd: 5_000_000,
        coloradoOnly: false,
      }),
    /Colorado-headquartered/,
  );

  await submitProofVaultEntry(db, {
    edition: "2026-directory",
    targetId: "access-venture-partners",
    verifiedUsd: 12_500_000,
    coloradoOnly: true,
    nowIso: "2026-03-15T00:00:00Z",
  });
  assert.equal((await listPublicProofStandings(db, "2026-directory")).length, 0);

  const published = await publishProofVaultEdition(db, "2026-directory", "2026-04-05T00:00:00.000Z");
  assert.equal(published.publishedCount, 1);
  assert.equal(published.purgeAfter, computePurgeTimestamp("2026-04-05T00:00:00.000Z", 90));

  const standings = await listPublicProofStandings(db, "2026-directory");
  assert.equal(standings.length, 1);
  assert.equal(standings[0]?.display_range, formatProofRangeUsd(12_500_000));
  assert.equal(Object.hasOwn(standings[0]!, "verified_usd"), false);

  const beforeExpiry = await purgeExpiredProofVault(db, "2026-06-01T00:00:00Z");
  assert.equal(beforeExpiry.purgedCount, 0);

  const app = createWorkerApp(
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
  const html = await (await app.fetch(new Request("https://venturus.example.com/"))).text();
  assert.ok(!html.includes("javascript:alert(1)"));

  const unauthIntake = await app.fetch(
    new Request("https://venturus.example.com/api/proof/intake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_id: "xss-investor", verified_usd: 100000, colorado_only: true }),
    }),
    { DB: db, PROOF_ADMIN_TOKEN: "top-secret" },
  );
  assert.equal(unauthIntake.status, 401);

  const logs: string[] = [];
  const origLog = console.log;
  console.log = (entry: unknown) => logs.push(String(entry));
  try {
    await app.scheduled(
      { cron: "0 6 * * 1", scheduledTime: Date.parse("2026-07-10T00:00:00Z") },
      { DB: db, REBUILD_WEBHOOK_URL: "https://secret.example.invalid/token/do-not-log" },
    );
  } finally {
    console.log = origLog;
  }
  assert.equal(logs.length, 1);
  assert.ok(!logs[0]!.includes("do-not-log"));
  assert.match(logs[0]!, /"purgedCount":1/);
  assert.equal(db.proofVault.length, 0);
});
