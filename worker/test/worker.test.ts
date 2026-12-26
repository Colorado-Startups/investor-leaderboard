#!/usr/bin/env node
// Unit tests for the Venturus Cloudflare Worker: HTML UI, dual-spec /mcp, account-required D1 ratings
// (immutable sub-keyed, one updatable rating per investor across editions), GET /api/ratings/mine,
// 5-tier rubric with 24-month effective decay, materialized Proof bands + 90-day raw purge, and privacy guards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import type { InvestorDirectoryBundle } from "../../mcp/core.ts";
import {
  listPublicKarmaStandings,
  purgeExpiredProofVault,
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
const initSql = readFileSync(path.join(root, "worker/migrations/0001_init.sql"), "utf8");
const migration002Sql = readFileSync(path.join(root, "worker/migrations/0002_account_unique_ratings.sql"), "utf8");

const TEST_SESSION_SECRET = "test-venturus-session-secret";

function encodeBase64Url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function signTestSession(
  payload: Record<string, unknown>,
  secret: string = TEST_SESSION_SECRET,
): Promise<string> {
  const payloadB64 = encodeBase64Url(JSON.stringify(payload));
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
  const sigHex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payloadB64}.${sigHex}`;
}

function createSqliteD1Adapter(sqlite: DatabaseSync): D1Database {
  function makeStmt(query: string, bound: unknown[] = []): D1PreparedStatement {
    return {
      bind(...values: unknown[]): D1PreparedStatement {
        return makeStmt(query, values);
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(query);
        return { success: true, results: stmt.all(...(bound as never[])) as T[] };
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        const stmt = sqlite.prepare(query);
        const row = stmt.get(...(bound as never[])) as T | undefined;
        return row ?? null;
      },
      async run(): Promise<D1Result> {
        const stmt = sqlite.prepare(query);
        const info = stmt.run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes) } };
      },
    };
  }

  return {
    prepare(query: string): D1PreparedStatement {
      return makeStmt(query);
    },
    async batch(statements: readonly D1PreparedStatement[]): Promise<D1Result[]> {
      const results: D1Result[] = [];
      sqlite.exec("BEGIN");
      try {
        for (const stmt of statements) {
          results.push(await stmt.run());
        }
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
      return results;
    },
  };
}

function setupSqliteDb(applyMigration002 = true): { sqlite: DatabaseSync; db: D1Database } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(initSql);
  if (applyMigration002) {
    sqlite.exec(migration002Sql);
  }
  return { sqlite, db: createSqliteD1Adapter(sqlite) };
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
  assert.match(html, /Colorado Investment Firms Leaderboard/);
  assert.ok(html.includes("https://coloradostartups.org/angel-investors/"));
  assert.ok(html.includes("https://coloradostartups.org/mcp/leaderbeard"));
  assert.match(html, /Venturus is a Hero Agent run by Colorado Startups\. It is read-only, powered by AI/);
  assert.match(html, /90-day purge/);
  assert.equal((html.match(/id="rate-karma"/g) ?? []).length, 1);
  assert.ok(html.includes('data-quest-key="karma-investors"'));
  assert.ok(html.includes('data-member-quest-id="karma_investors"'));
  assert.ok(html.includes('data-fast-path="verified-member"'));
  assert.ok(html.includes('data-auth-mode="account-required"'));
  assert.ok(html.includes("https://coloradostartups.org/investors/rate/#rate-karma"));
  assert.ok(html.includes("verified Colorado Startups account"));
  assert.ok(html.includes("one rating per investor"));
  assert.ok(html.includes("update it anytime"));
  assert.equal(html.includes("anonymous raters confirm"), false);
  assert.equal(html.includes("one-click email"), false);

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

test("ratings enforce verified account session, fail-closed Turnstile, single updatable row across editions, and GET /api/ratings/mine", async () => {
  const { sqlite, db } = setupSqliteDb(false);
  // Seed duplicate multi-edition rows before migration 0002 to verify deduplication keeps newest row.
  sqlite
    .prepare(
      `INSERT INTO verified_ratings (created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "2025-directory", "foundry-group", "b".repeat(64), JSON.stringify(makeScores(2)), 2);
  sqlite
    .prepare(
      `INSERT INTO verified_ratings (created_at, updated_at, edition, target_id, rater_hash, scores_json, weighted_score)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("2026-02-01T00:00:00.000Z", "2026-03-02T00:00:00.000Z", "2026-directory", "foundry-group", "b".repeat(64), JSON.stringify(makeScores(4)), 4);

  sqlite.exec(migration002Sql);
  const deduped = (
    sqlite
      .prepare("SELECT edition, weighted_score FROM verified_ratings WHERE target_id = 'foundry-group'")
      .all() as Array<{ edition: string; weighted_score: number }>
  ).map((r) => ({ ...r }));
  assert.deepEqual(deduped, [{ edition: "2026-directory", weighted_score: 4 }]);
  sqlite.prepare("DELETE FROM verified_ratings").run();

  let currentNow = "2026-12-20T00:00:00.000Z";
  const app = createWorkerApp(distInvestors, distStats, undefined, {
    now: () => currentNow,
    verifyTurnstile: async (token) => token === "valid-turnstile",
  });

  const env = {
    DB: db,
    TURNSTILE_SECRET: "test-secret",
    VERIFIED_SESSION_SECRET: TEST_SESSION_SECRET,
    PROOF_ADMIN_TOKEN: "admin-token",
  };
  const validExp = Math.floor(Date.parse("2027-12-20T00:00:00.000Z") / 1000);
  const expiredExp = Math.floor(Date.parse("2026-12-19T00:00:00.000Z") / 1000);

  // Fail closed when Turnstile or VERIFIED_SESSION_SECRET config is absent.
  const unconfigured = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    { DB: db, VERIFIED_SESSION_SECRET: TEST_SESSION_SECRET },
  );
  assert.equal(unconfigured.status, 503);

  const missingSecretPost = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    { DB: db, TURNSTILE_SECRET: "test-secret" },
  );
  assert.equal(missingSecretPost.status, 503);

  const missingSecretMine = await app.fetch(
    new Request("https://venturus.example.com/api/ratings/mine"),
    { DB: db, TURNSTILE_SECRET: "test-secret" },
  );
  assert.equal(missingSecretMine.status, 503);

  for (const p of ["/api/ratings", "/api/ratings/mine"]) {
    const preflight = await app.fetch(
      new Request(`https://venturus.example.com${p}`, { method: "OPTIONS" }),
      env,
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(preflight.headers.get("Cache-Control"), "private, no-store");
  }

  // Anonymous one-click email token confirmation is disabled.
  const tokenGetRes = await app.fetch(
    new Request("https://venturus.example.com/api/ratings?token=legacy-token-123"),
    env,
  );
  assert.equal(tokenGetRes.status, 403);
  assert.equal(tokenGetRes.headers.get("Cache-Control"), "private, no-store");

  const tokenPostRes = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "legacy-token-123" }),
    }),
    env,
  );
  assert.equal(tokenPostRes.status, 403);

  // Invalid / missing session tokens rejected with 401 on POST /api/ratings and GET /api/ratings/mine.
  const badSessions = [
    "",
    "malformed",
    await signTestSession({ sub: "inv-acct", emailVerified: true, exp: validExp }, "wrong-secret"),
    await signTestSession({ sub: "inv-acct", emailVerified: true, exp: expiredExp }),
    await signTestSession({ sub: "inv-acct", emailVerified: false, exp: validExp }),
    await signTestSession({ email: "nosub@example.com", emailVerified: true, exp: validExp }),
    await signTestSession({ sub: "   ", emailVerified: true, exp: validExp }),
  ];
  for (const tok of badSessions) {
    const postRes = await app.fetch(
      new Request("https://venturus.example.com/api/ratings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(tok ? { "X-CS-Verified-Session": tok } : {}),
        },
        body: JSON.stringify({
          target_id: "access-venture-partners",
          turnstile_token: "valid-turnstile",
          scores: makeScores(5),
        }),
      }),
      env,
    );
    assert.equal(postRes.status, 401);
    assert.equal(postRes.headers.get("Access-Control-Allow-Origin"), null);

    const mineRes = await app.fetch(
      new Request("https://venturus.example.com/api/ratings/mine?target_id=access-venture-partners", {
        headers: tok ? { "X-CS-Verified-Session": tok } : {},
      }),
      env,
    );
    assert.equal(mineRes.status, 401);
    assert.equal(mineRes.headers.get("Cache-Control"), "private, no-store");
  }

  // Cross-origin requests rejected with 403.
  const session0V1 = await signTestSession({
    sub: "founder-sub-0",
    email: "before-0@example.com",
    emailVerified: true,
    exp: validExp,
  });
  const crossPost = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
        "X-CS-Verified-Session": session0V1,
      },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(crossPost.status, 403);
  const crossMine = await app.fetch(
    new Request("https://venturus.example.com/api/ratings/mine", {
      headers: {
        Origin: "https://evil.example.com",
        "X-CS-Verified-Session": session0V1,
      },
    }),
    env,
  );
  assert.equal(crossMine.status, 403);

  // Fail closed 403 on bad Turnstile.
  const badHuman = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CS-Verified-Session": session0V1,
      },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        turnstile_token: "bad-token",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(badHuman.status, 403);

  // Submit 4 ratings -> quorum not reached yet.
  for (let i = 0; i < 4; i += 1) {
    const tok = await signTestSession({
      sub: `founder-sub-${i}`,
      email: `founder-${i}@example.com`,
      emailVerified: true,
      exp: validExp,
    });
    const postRes = await app.fetch(
      new Request("https://venturus.example.com/api/ratings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://venturus.example.com",
          "X-CS-Verified-Session": tok,
        },
        body: JSON.stringify({
          target_id: "access-venture-partners",
          turnstile_token: "valid-turnstile",
          scores: makeScores(i === 0 ? 3 : 5),
        }),
      }),
      env,
    );
    assert.equal(postRes.status, 200);
    assert.equal(postRes.headers.get("Cache-Control"), "private, no-store");
    assert.equal(postRes.headers.get("Access-Control-Allow-Origin"), null);
    const postBody = (await postRes.json()) as {
      ok: boolean;
      status: string;
      updated: boolean;
      rate_anchor: string;
      quest_key: string;
      member_quest_id: string;
    };
    assert.equal(postBody.ok, true);
    assert.equal(postBody.status, "verified");
    assert.equal(postBody.updated, false);
    assert.equal(postBody.rate_anchor, "#rate-karma");
    assert.equal(postBody.quest_key, "karma-investors");
    assert.equal(postBody.member_quest_id, "karma_investors");
  }

  const rawRaters = sqlite.prepare("SELECT rater_hash FROM verified_ratings").all() as Array<{ rater_hash: string }>;
  assert.equal(rawRaters.length, 4);
  assert.ok(rawRaters.every((r) => !r.rater_hash.includes("@") && !r.rater_hash.includes("founder-sub") && /^[a-f0-9]{64}$/.test(r.rater_hash)));

  const beforeQuorum = (await (
    await app.fetch(new Request("https://venturus.example.com/api/karma"), env)
  ).json()) as Record<string, unknown>;
  assert.equal((beforeQuorum.entries as unknown[]).length, 0);
  assert.equal(beforeQuorum.collecting_count, 1);
  assert.equal(Object.hasOwn(beforeQuorum, "gated_target_ids"), false);
  assert.equal(Object.hasOwn(beforeQuorum, "collecting_target_ids"), false);

  // Update founder-sub-0 after email change and edition change -> single row preserved, created_at preserved.
  currentNow = "2027-01-05T00:00:00.000Z";
  const session0V2 = await signTestSession({
    sub: "founder-sub-0",
    email: "after-0@example.com",
    emailVerified: true,
    exp: Math.floor(Date.parse("2028-01-05T00:00:00.000Z") / 1000),
  });
  const updateRes = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CS-Verified-Session": session0V2,
      },
      body: JSON.stringify({
        edition: "2027-directory",
        target_id: "access-venture-partners",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(updateRes.status, 200);
  assert.equal(((await updateRes.json()) as { updated: boolean }).updated, true);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM verified_ratings").get() as { c: number }).c, 4);

  // GET /api/ratings/mine returns updated rating with private, no-store headers and zero rater_hash/sub/email leakage.
  const singleMine = await app.fetch(
    new Request("https://venturus.example.com/api/ratings/mine?target_id=access-venture-partners", {
      headers: { "X-CS-Verified-Session": session0V2 },
    }),
    env,
  );
  assert.equal(singleMine.status, 200);
  assert.equal(singleMine.headers.get("Cache-Control"), "private, no-store");
  assert.equal(singleMine.headers.get("Vary"), "X-CS-Verified-Session, Origin");
  assert.equal(singleMine.headers.get("Access-Control-Allow-Origin"), null);
  const singleText = await singleMine.text();
  assert.ok(!singleText.includes("rater_hash"));
  assert.ok(!singleText.includes("founder-sub-0"));
  assert.ok(!singleText.includes("after-0@example.com"));
  const singleBody = JSON.parse(singleText) as {
    ok: boolean;
    rating: { target_id: string; edition: string; weighted_score: number; created_at: string; updated_at: string };
  };
  assert.equal(singleBody.ok, true);
  assert.equal(singleBody.rating.target_id, "access-venture-partners");
  assert.equal(singleBody.rating.edition, "2027-directory");
  assert.equal(singleBody.rating.weighted_score, 5);
  assert.equal(singleBody.rating.created_at, "2026-12-20T00:00:00.000Z");
  assert.equal(singleBody.rating.updated_at, "2027-01-05T00:00:00.000Z");

  const listMine = await app.fetch(
    new Request("https://venturus.example.com/api/ratings/mine", {
      headers: { "X-CS-Verified-Session": session0V2 },
    }),
    env,
  );
  assert.equal(listMine.status, 200);
  const listBody = (await listMine.json()) as { ok: boolean; ratings: Array<{ target_id: string }> };
  assert.equal(listBody.ratings.length, 1);
  assert.equal(listBody.ratings[0]?.target_id, "access-venture-partners");

  const badTargetMine = await app.fetch(
    new Request("https://venturus.example.com/api/ratings/mine?target_id=BAD_ID", {
      headers: { "X-CS-Verified-Session": session0V2 },
    }),
    env,
  );
  assert.equal(badTargetMine.status, 400);

  // Submit 5th distinct account rating -> quorum reached.
  const session4 = await signTestSession({
    sub: "founder-sub-4",
    email: "founder-4@example.com",
    emailVerified: true,
    exp: Math.floor(Date.parse("2028-01-05T00:00:00.000Z") / 1000),
  });
  const fifthRes = await app.fetch(
    new Request("https://venturus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CS-Verified-Session": session4,
      },
      body: JSON.stringify({
        target_id: "access-venture-partners",
        turnstile_token: "valid-turnstile",
        scores: makeScores(5),
      }),
    }),
    env,
  );
  assert.equal(fifthRes.status, 200);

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

  const { db } = setupSqliteDb(true);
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
  const { sqlite, db } = setupSqliteDb(true);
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
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM proof_vault_submissions").get()!.c, 0);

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
  sqlite
    .prepare(
      `INSERT INTO proof_vault_submissions (created_at, edition, target_id, verified_usd, colorado_only, verified, published_at, purge_after)
       VALUES (?, ?, ?, ?, 1, 1, ?, NULL)`,
    )
    .run("2026-03-01T00:00:00Z", "2026-directory", "access-venture-partners", 100_000, "2026-04-01T00:00:00.000Z");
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
