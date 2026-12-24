// Venturus Leaderboard Engine Worker: Cloudflare Free Edge host for directory overview,
// investors.json, stats.json, tracks.json, one-click email-verified D1 ratings,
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
  confirmRatingToken,
  constantTimeEquals,
  createPendingRatingToken,
  hashRaterIdentity,
  listPublicKarmaStandings,
  listPublicProofStandings,
  publishProofVaultEdition,
  purgeExpiredProofVault,
  rollbackRatingToken,
  sendVerificationEmail,
  submitProofVaultEntry,
  validateEmail,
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
  readonly RATER_SALT?: string;
  readonly MAILER_WEBHOOK_URL?: string;
  readonly MAILER_WEBHOOK_SECRET?: string;
  readonly PROOF_ADMIN_TOKEN?: string;
  readonly REBUILD_WEBHOOK_URL?: string;
}

export interface WorkerAppOptions {
  readonly verifyTurnstile?: (token: string, secret: string, remoteIp?: string) => Promise<boolean>;
  readonly sendEmail?: (input: {
    readonly webhookUrl: string;
    readonly webhookSecret?: string;
    readonly toEmail: string;
    readonly confirmUrl: string;
    readonly edition: string;
    readonly targetId: string;
    readonly expiresAt: string;
  }) => Promise<boolean>;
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

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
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
<title>Colorado Investor Leaderboard | Venturus</title>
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
<h1>Colorado Investor Leaderboard</h1>
<p>${esc(DISCLOSURE)} Past-year verified amount invested into Colorado-HQ companies (March intake to April reveal, ${RAW_PROOF_PURGE_DAYS}-day purge) and 7-criteria Investor World Impact Karma.</p>
<div class="kpis">
  <div class="kpi"><strong>${investors.length}</strong> verified directory investors</div>
  <div class="kpi"><strong>C = ${BAYESIAN_PRIOR_MEAN.toFixed(1)}, m = ${BAYESIAN_SHRINKAGE_M}</strong> Investor Karma (${DECAY_HALF_LIFE_MONTHS}m decay, N >= ${RATING_MIN_PUBLIC} top-public)</div>
  <div class="kpi"><strong>${esc(origin)}/mcp/venturus</strong> Dual-spec MCP (2026-07-28 + 2025-06-18)</div>
</div>
<div class="card">
  <h2>Open Data &amp; API Feeds</h2>
  <p><a class="btn" href="/investors.json">investors.json</a> <a href="/stats.json">stats.json</a> | <a href="/rubric/tracks.json">tracks.json</a> | <a href="/api/karma">api/karma</a> | <a href="/api/proof">api/proof</a> | <a href="/mcp/venturus">/mcp/venturus discovery</a></p>
</div>
<section id="rate-karma" class="card" data-quest-key="${KARMA_QUEST_KEY}" data-member-quest-id="${MEMBER_QUEST_ID}" data-fast-path="verified-member">
  <h2>Rate World Impact Karma (7 Criteria)</h2>
  <p>Verified Colorado Startups community members complete the first-rating quest (<code>${KARMA_QUEST_KEY}</code> / <code>${MEMBER_QUEST_ID}</code>) in one step with no extra confirmation email; anonymous raters confirm via Turnstile plus one-click email verification.</p>
  <p><a class="btn" href="${CANONICAL_RATE_URL}">Rate an Investor</a></p>
</section>
<div class="card">
  <h2>Investor Types</h2>
  <table><thead><tr><th>Type</th><th>Firms</th></tr></thead><tbody>${typeRows}</tbody></table>
</div>
<div class="card">
  <h2>Verified Investor Directory (Unranked A to Z)</h2>
  <table><thead><tr><th>Investor</th><th>City</th><th>Region</th><th>Type</th></tr></thead><tbody>${investorRows}</tbody></table>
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
  const sendEmail = options.sendEmail ?? sendVerificationEmail;

  return {
    async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") {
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

      if (url.pathname === "/api/ratings" && request.method === "GET") {
        if (!env.DB) {
          return jsonResponse({ error: "Rating confirmation is not configured on this environment" }, 503);
        }
        const token = url.searchParams.get("token") ?? "";
        if (!token.trim()) {
          return jsonResponse({ error: "Verification token is required" }, 400);
        }
        const result = await confirmRatingToken(env.DB, token);
        if (!result.ok) {
          return jsonResponse({ error: result.error }, result.status);
        }
        return jsonResponse({
          ok: true,
          verified: true,
          edition: result.edition,
          target_id: result.target_id,
          weighted_score: result.weighted_score,
          rate_anchor: RATE_KARMA_ANCHOR,
          quest_key: KARMA_QUEST_KEY,
          member_quest_id: MEMBER_QUEST_ID,
        });
      }

      if (url.pathname === "/api/ratings" && request.method === "POST") {
        if (!env.DB || !env.RATER_SALT || !env.TURNSTILE_SECRET || !env.MAILER_WEBHOOK_URL) {
          return jsonResponse({ error: "Rating intake is not configured on this environment" }, 503);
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
        const turnstileToken = typeof payload.turnstile_token === "string" ? payload.turnstile_token : "";

        if (!investorIds.has(targetId)) {
          return jsonResponse({ error: "Unknown investor target_id" }, 400);
        }

        let normalizedEmail: string;
        try {
          normalizedEmail = validateEmail(payload.email);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Valid email is required";
          return jsonResponse({ error: msg }, 400);
        }

        const verifiedHuman = await verifyTurnstile(
          turnstileToken,
          env.TURNSTILE_SECRET,
          request.headers.get("CF-Connecting-IP") ?? undefined,
        );
        if (!verifiedHuman) {
          return jsonResponse({ error: "Turnstile verification failed" }, 403);
        }

        let pending: Awaited<ReturnType<typeof createPendingRatingToken>>;
        try {
          const raterHash = await hashRaterIdentity(normalizedEmail, env.RATER_SALT);
          pending = await createPendingRatingToken(env.DB, {
            edition,
            targetId,
            raterHash,
            scores: payload.scores,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Invalid rating submission";
          return jsonResponse({ error: msg }, 400);
        }

        const confirmUrl = `${url.origin}/api/ratings?token=${encodeURIComponent(pending.token)}`;
        const delivered = await sendEmail({
          webhookUrl: env.MAILER_WEBHOOK_URL,
          webhookSecret: env.MAILER_WEBHOOK_SECRET,
          toEmail: normalizedEmail,
          confirmUrl,
          edition,
          targetId,
          expiresAt: pending.expiresAt,
        });
        if (!delivered) {
          await rollbackRatingToken(env.DB, pending.tokenHash);
          return jsonResponse({ error: "Verification email delivery failed" }, 503);
        }

        return jsonResponse(
          {
            ok: true,
            status: "verification_sent",
            edition,
            target_id: targetId,
            expires_at: pending.expiresAt,
            rate_anchor: RATE_KARMA_ANCHOR,
            quest_key: KARMA_QUEST_KEY,
            member_quest_id: MEMBER_QUEST_ID,
          },
          202,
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
