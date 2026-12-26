// Venturus Leaderboard Engine Worker: Cloudflare Free Edge host for directory overview,
// investors.json, stats.json, tracks.json, account-required D1 ratings + GET /api/ratings/mine,
// March/April Proof Vault with materialized public bands + 90-day raw purge,
// and dual-spec Streamable HTTP /mcp (2026-07-28 + 2025-06-18).

import distInvestors from "../../dist/investors.json" with { type: "json" };
import distStats from "../../dist/stats.json" with { type: "json" };
import rubricTracks from "../../rubric/tracks.json" with { type: "json" };
import {
  createVenturusCore,
  DISCLOSURE,
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSIONS,
  type FanFavoritesSeed,
  type InvestorDirectoryBundle,
} from "../../mcp/core.ts";

import {
  constantTimeEquals,
  getMyInvestorRating,
  hashAccountSubject,
  listMyInvestorRatings,
  listPublicKarmaStandings,
  listPublicProofStandings,
  publishProofVaultEdition,
  purgeExpiredProofVault,
  submitProofVaultEntry,
  upsertVerifiedRating,
  verifySessionToken,
  verifyTurnstileToken,
  type D1Database,
} from "./db.ts";
import {
  BAYESIAN_PRIOR_MEAN,
  BAYESIAN_SHRINKAGE_M,
  DECAY_HALF_LIFE_MONTHS,
  RATING_MIN_PUBLIC,
  RAW_PROOF_PURGE_DAYS,
} from "./tiers.ts";

export interface StatsBundle {
  readonly edition: string;
  readonly kind: string;
  readonly total: number;
  readonly by_type: Readonly<Record<string, number>>;
  readonly tracks: readonly string[];
  readonly fan_favorites_status: string;
}

export interface WorkerEnv {
  readonly DB?: D1Database;
  readonly TURNSTILE_SECRET?: string;
  readonly VERIFIED_SESSION_SECRET?: string;
  readonly PROOF_ADMIN_TOKEN?: string;
  readonly REBUILD_WEBHOOK_URL?: string;
}

export interface WorkerAppOptions {
  readonly verifyTurnstile?: (token: string, secret: string, remoteIp?: string) => Promise<boolean>;
  readonly now?: () => string;
}

export const RATE_KARMA_ANCHOR = "#rate-karma";
export const KARMA_QUEST_KEY = "karma-investors";
export const MEMBER_QUEST_ID = "karma_investors";
export const CANONICAL_RATE_URL = "https://coloradostartups.org/investors/rate/#rate-karma";

const DEFAULT_SEED: FanFavoritesSeed = {
  edition: "2026-directory",
  status: "collecting",
  min_ratings: RATING_MIN_PUBLIC,
  entries: [],
};

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
};

const PRIVATE_API_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Cache-Control": "private, no-store",
  Vary: "X-CS-Verified-Session, Origin",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

function privateJsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...PRIVATE_API_HEADERS,
      ...extraHeaders,
    },
  });
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function validUrl(url: unknown): string {
  const text = String(url ?? "").trim();
  if (!text || text.length > 500 || /[\u0000-\u0020]/.test(text)) return "";
  try {
    const u = new URL(text);
    return /^https?:$/.test(u.protocol) ? u.toString() : "";
  } catch {
    return "";
  }
}

function isAdminAuthorized(request: Request, env: WorkerEnv): boolean {
  const expected = env.PROOF_ADMIN_TOKEN?.trim() ?? "";
  if (!expected) return false;
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const token = auth.slice(7).trim();
  return token.length > 0 && constantTimeEquals(token, expected);
}

export function renderDirectoryHtml(
  bundle: InvestorDirectoryBundle,
  stats: StatsBundle,
  origin: string,
): string {
  const investors = bundle.investors ?? [];
  const typeRows = Object.entries(stats.by_type ?? {})
    .sort(([a, na], [b, nb]) => nb - na || a.localeCompare(b))
    .map(([kind, n]) => `<tr><td><code>${esc(kind)}</code></td><td>${n}</td></tr>`)
    .join("");
  const investorRows = investors
    .map((investor) => {
      const safeUrl = validUrl(investor.website);
      const link = safeUrl
        ? `<a href="${esc(safeUrl)}" rel="noopener noreferrer">${esc(investor.name)}</a>`
        : esc(investor.name);
      return `<tr><td>${link}</td><td>${esc(investor.hq_city)}</td><td><code>${esc(investor.region ?? "elsewhere")}</code></td><td><code>${esc(investor.investor_type)}</code></td></tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Colorado Investment Firms Leaderboard | Venturus</title>
<style>
:root{color-scheme:only light;--bg:#FFFFFF;--surface:#F2F4F8;--ink:#001970;--dim:#384C8F;--rule:#D6DAE8;--gold:#FFD100}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,sans-serif}
main{max-width:62rem;margin:0 auto;padding:2rem 1rem}
.card{background:var(--surface);border:1px solid var(--rule);border-radius:10px;padding:1rem;margin:1rem 0}
.kpis{display:flex;gap:1rem;flex-wrap:wrap}
.kpi{background:var(--bg);border:1px solid var(--rule);border-radius:8px;padding:.75rem 1rem}
.btn{display:inline-block;background:var(--gold);color:var(--ink);font-weight:700;padding:.5rem .9rem;border-radius:6px;text-decoration:none}
table{width:100%;border-collapse:collapse;background:var(--bg)}td,th{text-align:left;padding:.5rem;border-bottom:1px solid var(--rule)}
.meta{color:var(--dim);font-size:.9rem}
</style>
</head>
<body>
<main>
<h1>Colorado Investment Firms Leaderboard</h1>
<p>${esc(DISCLOSURE)} Past-year verified amount invested into Colorado-HQ companies (March intake to April reveal, ${RAW_PROOF_PURGE_DAYS}-day purge) and 7-criteria Investor World Impact Karma.</p>
<p class="meta">Scope: investment firms (VCs, micro-VCs, angel groups, family offices, corporate VCs, growth equity, impact funds, and accelerators). Individual angels writing personal checks: <a href="https://coloradostartups.org/angel-investors/">coloradostartups.org/angel-investors/</a> (<a href="https://github.com/Colorado-Startups/angel-investor-leaderboard">Colorado-Startups/angel-investor-leaderboard</a>). Consolidated MCP: <a href="https://coloradostartups.org/mcp/leaderbeard">coloradostartups.org/mcp/leaderbeard</a>.</p>
<div class="kpis">
  <div class="kpi"><strong>${investors.length}</strong> verified directory investment firms</div>
  <div class="kpi"><strong>C = ${BAYESIAN_PRIOR_MEAN.toFixed(1)}, m = ${BAYESIAN_SHRINKAGE_M}</strong> Investor Karma (${DECAY_HALF_LIFE_MONTHS}m decay, N >= ${RATING_MIN_PUBLIC} top-public)</div>
  <div class="kpi"><strong>${esc(origin)}/mcp/venturus</strong> Dual-spec MCP (2026-07-28 + 2025-06-18)</div>
</div>
<div class="card">
  <h2>Open Data &amp; API Feeds</h2>
  <p><a class="btn" href="/investors.json">investors.json</a> <a href="/stats.json">stats.json</a> | <a href="/rubric/tracks.json">tracks.json</a> | <a href="/api/karma">api/karma</a> | <a href="/api/proof">api/proof</a> | <a href="/mcp/venturus">/mcp/venturus discovery</a></p>
</div>
<section id="rate-karma" class="card" data-quest-key="${KARMA_QUEST_KEY}" data-member-quest-id="${MEMBER_QUEST_ID}" data-fast-path="verified-member" data-auth-mode="account-required">
  <h2>Rate World Impact Karma (7 Criteria)</h2>
  <p>Rating requires a verified Colorado Startups account. Each account holds one rating per investor and can update it anytime on <a href="${CANONICAL_RATE_URL}">coloradostartups.org/investors/rate/#rate-karma</a>. Your first rating completes the quest (<code>${KARMA_QUEST_KEY}</code> / <code>${MEMBER_QUEST_ID}</code>).</p>
  <p><a class="btn" href="${CANONICAL_RATE_URL}">Rate an Investor</a></p>
</section>
<div class="card">
  <h2>Investment Firm Types</h2>
  <table><thead><tr><th>Type</th><th>Firms</th></tr></thead><tbody>${typeRows}</tbody></table>
</div>
<div class="card">
  <h2>Verified Investment Firms Directory (Unranked A to Z)</h2>
  <table><thead><tr><th>Firm</th><th>City</th><th>Region</th><th>Type</th></tr></thead><tbody>${investorRows}</tbody></table>
</div>
</main>
</body>
</html>`;
}

export function createWorkerApp(
  bundle: InvestorDirectoryBundle = distInvestors as InvestorDirectoryBundle,
  stats: StatsBundle = distStats as StatsBundle,
  seed: FanFavoritesSeed = DEFAULT_SEED,
  options: WorkerAppOptions = {},
) {
  const staticCore = createVenturusCore(bundle, seed);
  const investorIds = new Set(bundle.investors.map((inv) => inv.id));
  const verifyTurnstile = options.verifyTurnstile ?? verifyTurnstileToken;
  const now = options.now ?? (() => new Date().toISOString());

  return {
    async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") {
        if (url.pathname === "/api/ratings" || url.pathname === "/api/ratings/mine") {
          return new Response(null, { status: 204, headers: PRIVATE_API_HEADERS });
        }
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (url.pathname === "/" && request.method === "GET") {
        return new Response(renderDirectoryHtml(bundle, stats, url.origin), {
          headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" },
        });
      }
      if (url.pathname === "/investors.json" && request.method === "GET") {
        return jsonResponse(bundle);
      }
      if (url.pathname === "/stats.json" && request.method === "GET") {
        return jsonResponse(stats);
      }
      if (url.pathname === "/rubric/tracks.json" && request.method === "GET") {
        return jsonResponse(rubricTracks);
      }
      if (url.pathname === "/.well-known/oauth-protected-resource" && request.method === "GET") {
        return jsonResponse({
          resource: `${url.origin}/mcp/venturus`,
          scopes_supported: ["mcp:read"],
          bearer_methods_supported: [],
          resource_documentation: "https://github.com/Colorado-Startups/investor-leaderboard",
        });
      }

      if (url.pathname === "/api/karma" && request.method === "GET") {
        if (!env.DB) {
          return jsonResponse({
            edition: bundle.edition,
            status: seed.status,
            visibility_mode: "top-public",
            min_ratings: RATING_MIN_PUBLIC,
            entries: [],
            gated_count: 0,
            collecting_count: 0,
          });
        }
        const summary = await listPublicKarmaStandings(env.DB, bundle.edition);
        return jsonResponse({
          status: summary.entries.length > 0 ? "published" : seed.status,
          ...summary,
        });
      }

      if (url.pathname === "/api/ratings/mine") {
        if (!env.DB || !env.VERIFIED_SESSION_SECRET?.trim()) {
          return privateJsonResponse({ ok: false, error: "Rating lookup is not configured on this environment" }, 503);
        }
        if (request.method !== "GET") {
          return privateJsonResponse({ ok: false, error: "Method not allowed" }, 405, { Allow: "GET" });
        }
        const originHeader = request.headers.get("Origin");
        if (originHeader && originHeader !== url.origin) {
          return privateJsonResponse({ ok: false, error: "Cross-origin rating lookup rejected" }, 403);
        }
        const rawSession = request.headers.get("X-CS-Verified-Session")?.trim() ?? "";
        const verifiedSession = await verifySessionToken(rawSession, env.VERIFIED_SESSION_SECRET, now());
        if (!verifiedSession) {
          return privateJsonResponse({ ok: false, error: "Verified Colorado Startups account session is required" }, 401);
        }
        const raterHash = await hashAccountSubject(verifiedSession.sub);
        const targetParam = url.searchParams.has("target_id")
          ? url.searchParams.get("target_id")
          : url.searchParams.has("targetId")
            ? url.searchParams.get("targetId")
            : null;
        if (targetParam !== null) {
          const targetId = targetParam.trim();
          if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetId)) {
            return privateJsonResponse({ ok: false, error: "Valid kebab-case target_id is required" }, 400);
          }
          const rating = await getMyInvestorRating(env.DB, raterHash, targetId);
          return privateJsonResponse({ ok: true, rating }, 200);
        }
        const ratings = await listMyInvestorRatings(env.DB, raterHash);
        return privateJsonResponse({ ok: true, ratings }, 200);
      }

      if (url.pathname === "/api/ratings" && request.method === "GET") {
        return privateJsonResponse(
          {
            ok: false,
            error:
              "Anonymous email token confirmation is disabled. Sign in with a verified Colorado Startups account and use POST /api/ratings or GET /api/ratings/mine.",
          },
          403,
        );
      }

      if (url.pathname === "/api/ratings" && request.method === "POST") {
        if (!env.DB || !env.TURNSTILE_SECRET || !env.VERIFIED_SESSION_SECRET?.trim()) {
          return privateJsonResponse({ ok: false, error: "Rating intake is not configured on this environment" }, 503);
        }
        const originHeader = request.headers.get("Origin");
        if (originHeader && originHeader !== url.origin) {
          return privateJsonResponse({ ok: false, error: "Cross-origin session rating rejected" }, 403);
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return privateJsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
        }
        if (body === null || typeof body !== "object" || Array.isArray(body)) {
          return privateJsonResponse({ ok: false, error: "Body must be a JSON object" }, 400);
        }
        const payload = body as Record<string, unknown>;
        if (typeof payload.token === "string") {
          return privateJsonResponse({ ok: false, error: "Anonymous email token confirmation is disabled" }, 403);
        }

        const headerSession = request.headers.get("X-CS-Verified-Session");
        const bodySession = typeof payload.verifiedSession === "string" ? payload.verifiedSession : null;
        const rawSession = (headerSession ?? bodySession)?.trim() ?? "";
        const nowIso = now();
        const verifiedSession = await verifySessionToken(rawSession, env.VERIFIED_SESSION_SECRET, nowIso);
        if (!verifiedSession) {
          return privateJsonResponse(
            { ok: false, error: "Verified Colorado Startups account session with immutable subject ID is required" },
            401,
          );
        }

        const targetId = typeof payload.target_id === "string" ? payload.target_id : "";
        const edition = typeof payload.edition === "string" ? payload.edition : bundle.edition;
        const turnstileToken = typeof payload.turnstile_token === "string" ? payload.turnstile_token : "";

        if (!investorIds.has(targetId)) {
          return privateJsonResponse({ ok: false, error: "Unknown investor target_id" }, 400);
        }

        const verifiedHuman = await verifyTurnstile(
          turnstileToken,
          env.TURNSTILE_SECRET,
          request.headers.get("CF-Connecting-IP") ?? undefined,
        );
        if (!verifiedHuman) {
          return privateJsonResponse({ ok: false, error: "Turnstile verification failed" }, 403);
        }

        const raterHash = await hashAccountSubject(verifiedSession.sub);
        let saved: Awaited<ReturnType<typeof upsertVerifiedRating>>;
        try {
          saved = await upsertVerifiedRating(env.DB, {
            edition,
            targetId,
            raterHash,
            scores: payload.scores,
            nowIso,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Invalid rating submission";
          return privateJsonResponse({ ok: false, error: msg }, 400);
        }

        return privateJsonResponse(
          {
            ok: true,
            status: "verified",
            verified: true,
            updated: saved.updated,
            message: saved.updated ? "Rating updated." : "Rating saved.",
            edition,
            target_id: targetId,
            weighted_score: saved.weightedScore,
            rate_anchor: RATE_KARMA_ANCHOR,
            quest_key: KARMA_QUEST_KEY,
            member_quest_id: MEMBER_QUEST_ID,
          },
          200,
        );
      }

      if (url.pathname === "/api/proof" && request.method === "GET") {
        if (!env.DB) {
          return jsonResponse({
            edition: bundle.edition,
            status: "collecting",
            collection_month: "March",
            reveal_month: "April",
            purge_days: RAW_PROOF_PURGE_DAYS,
            entries: [],
          });
        }
        const entries = await listPublicProofStandings(env.DB, bundle.edition);
        return jsonResponse({
          edition: bundle.edition,
          status: entries.length > 0 ? "published" : "collecting",
          collection_month: "March",
          reveal_month: "April",
          purge_days: RAW_PROOF_PURGE_DAYS,
          entries,
        });
      }

      if (url.pathname === "/api/proof/intake" && request.method === "POST") {
        if (!env.DB || !env.PROOF_ADMIN_TOKEN) {
          return jsonResponse({ error: "Proof Vault intake is not configured" }, 503);
        }
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body" }, 400);
        }
        if (body === null || typeof body !== "object" || Array.isArray(body)) {
          return jsonResponse({ error: "Body must be a JSON object" }, 400);
        }
        const payload = body as Record<string, unknown>;
        const targetId = typeof payload.target_id === "string" ? payload.target_id : "";
        const edition = typeof payload.edition === "string" ? payload.edition : bundle.edition;
        const verifiedUsd = typeof payload.verified_usd === "number" ? payload.verified_usd : -1;
        const coloradoOnly = payload.colorado_only === true;
        if (!investorIds.has(targetId)) {
          return jsonResponse({ error: "Unknown investor target_id" }, 400);
        }
        try {
          await submitProofVaultEntry(env.DB, { edition, targetId, verifiedUsd, coloradoOnly });
          return jsonResponse({ ok: true, edition, target_id: targetId }, 201);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Invalid Proof Vault entry";
          return jsonResponse({ error: msg }, 400);
        }
      }

      if (url.pathname === "/api/proof/publish" && request.method === "POST") {
        if (!env.DB || !env.PROOF_ADMIN_TOKEN) {
          return jsonResponse({ error: "Proof Vault publication is not configured" }, 503);
        }
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        let body: unknown = {};
        const rawText = await request.text();
        if (rawText.trim()) {
          try {
            body = JSON.parse(rawText);
          } catch {
            return jsonResponse({ error: "Invalid JSON body" }, 400);
          }
          if (body === null || typeof body !== "object" || Array.isArray(body)) {
            return jsonResponse({ error: "Body must be a JSON object" }, 400);
          }
        }
        const payload = body as Record<string, unknown>;
        const edition = typeof payload.edition === "string" ? payload.edition : bundle.edition;
        const publishedAt =
          typeof payload.published_at === "string" ? payload.published_at : new Date().toISOString();
        try {
          const published = await publishProofVaultEdition(env.DB, edition, publishedAt);
          return jsonResponse({ ok: true, edition, ...published });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Invalid Proof Vault publication";
          return jsonResponse({ error: msg }, 400);
        }
      }

      if (url.pathname === "/api/proof/purge" && request.method === "POST") {
        if (!env.DB || !env.PROOF_ADMIN_TOKEN) {
          return jsonResponse({ error: "Proof Vault purge is not configured" }, 503);
        }
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        const result = await purgeExpiredProofVault(env.DB);
        return jsonResponse({ ok: true, ...result });
      }

      if (url.pathname === "/mcp" || url.pathname === "/mcp/venturus") {
        if (request.method === "GET") {
          const accept = (request.headers.get("accept") ?? "").toLowerCase();
          if (accept.includes("text/event-stream")) {
            return new Response("Method Not Allowed", {
              status: 405,
              headers: { Allow: "POST, OPTIONS", "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS },
            });
          }
          return jsonResponse({
            id: SERVER_INFO.id,
            name: SERVER_INFO.name,
            title: SERVER_INFO.title,
            transport: "streamable-http",
            protocols: [...SUPPORTED_PROTOCOL_VERSIONS],
            mcp: `${url.origin}/mcp/venturus`,
            instructions: DISCLOSURE,
            readOnly: true,
          });
        }
        if (request.method === "POST") {
          let message: unknown;
          try {
            message = JSON.parse(await request.text());
          } catch {
            return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
          }
          let core = staticCore;
          if (env.DB) {
            const [karma, proof] = await Promise.all([
              listPublicKarmaStandings(env.DB, bundle.edition),
              listPublicProofStandings(env.DB, bundle.edition),
            ]);
            core = createVenturusCore(
              bundle,
              {
                edition: bundle.edition,
                status: karma.entries.length > 0 ? "published" : seed.status,
                min_ratings: karma.min_ratings,
                entries: karma.entries,
              },
              {
                status: proof.length > 0 ? "published" : "unavailable",
                entries: proof,
              },
            );
          }
          const out = core.handlePayload(message);
          if (out === null) {
            return new Response(null, { status: 202, headers: CORS_HEADERS });
          }
          return jsonResponse(out);
        }
      }
      return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    },

    async scheduled(event: { readonly cron?: string; readonly scheduledTime?: number }, env: WorkerEnv = {}): Promise<void> {
      const nowIso = event.scheduledTime ? new Date(event.scheduledTime).toISOString() : new Date().toISOString();
      const purged = env.DB ? await purgeExpiredProofVault(env.DB, nowIso) : { purgedCount: 0 };
      console.log(
        JSON.stringify({
          event: "weekly-investor-check",
          cron: event.cron ?? "manual",
          purgedCount: purged.purgedCount,
          webhookConfigured: Boolean(env.REBUILD_WEBHOOK_URL),
        }),
      );
    },
  };
}

export default createWorkerApp();
