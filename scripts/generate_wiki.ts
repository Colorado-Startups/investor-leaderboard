#!/usr/bin/env node
/**
 * Deterministically generate docs/wiki/Home.md and docs/wiki/_Sidebar.md
 * from dist/investors.json, dist/stats.json, data/fan-favorites/2026-seed.json,
 * and product.lock.
 *
 *   node scripts/generate_wiki.ts          write docs/wiki/Home.md and docs/wiki/_Sidebar.md
 *   node scripts/generate_wiki.ts --check  verify generated wiki files are current
 *
 * Uses only built-in Node modules and local validator exports.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  KINDS,
  REGION_SLUGS,
  type InvestorRecord,
} from "./validate_and_build.ts";

export interface ProductLock {
  upstream: string;
  ref: string;
  commit: string;
  updatedAt: string;
}

export interface InvestorBundle {
  edition: string;
  kind: string;
  investors: InvestorRecord[];
}

export interface InvestorStats {
  edition: string;
  kind: string;
  total: number;
  by_type: Record<string, number>;
  tracks: string[];
  fan_favorites_status: string;
}

export interface FanFavoritesSeed {
  edition: string;
  status: string;
  min_ratings: number;
  entries: unknown[];
}

function readText(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

function loadJson<T>(filePath: string): T {
  return JSON.parse(readText(filePath)) as T;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedCountsDesc(counts: Record<string, number>): Array<[string, number]> {
  return Object.entries(counts).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return compareCodeUnits(a[0], b[0]);
  });
}

export function renderWikiHome(
  bundle: InvestorBundle,
  stats: InvestorStats,
  fanSeed: FanFavoritesSeed,
  lock: ProductLock,
): string {
  const streetPinnedCount = bundle.investors.filter(
    (investor) => typeof investor.lat === "number" && typeof investor.lon === "number",
  ).length;
  const sourceCount = bundle.investors.reduce(
    (acc, investor) => acc + investor.sources.length,
    0,
  );

  const regionCounts = new Map<string, number>();
  for (const slug of REGION_SLUGS) {
    regionCounts.set(slug, 0);
  }
  let unassignedCount = 0;
  const hqCounts: Record<string, number> = {};
  for (const investor of bundle.investors) {
    if (typeof investor.region === "string" && regionCounts.has(investor.region)) {
      regionCounts.set(investor.region, (regionCounts.get(investor.region) ?? 0) + 1);
    } else {
      unassignedCount += 1;
    }
    hqCounts[investor.hq_city] = (hqCounts[investor.hq_city] ?? 0) + 1;
  }

  const regionRows: string[] = [];
  for (const slug of REGION_SLUGS) {
    regionRows.push(`| \`${slug}\` | ${regionCounts.get(slug) ?? 0} |`);
  }
  if (unassignedCount > 0) {
    regionRows.push(`| \`unassigned\` | ${unassignedCount} |`);
  }

  const typeCounts: Record<string, number> = {};
  for (const kind of KINDS) {
    typeCounts[kind] = stats.by_type[kind] ?? 0;
  }
  for (const [kind, count] of Object.entries(stats.by_type)) {
    if (!Object.hasOwn(typeCounts, kind)) {
      typeCounts[kind] = count;
    }
  }
  const typeEntries = sortedCountsDesc(typeCounts);
  const activeTypeCount = typeEntries.filter(([, count]) => count > 0).length;
  const typeRows = typeEntries.map(([kind, count]) => `| \`${kind}\` | ${count} |`);

  const hqEntries = sortedCountsDesc(hqCounts);
  const topHqRows = hqEntries
    .filter(([, count]) => count >= 2)
    .map(([city, count]) => `| ${city} | ${count} |`);

  const shortCommit = lock.commit.slice(0, 7);

  const lines: string[] = [
    "# 💎 Investment Firms Leaderboard Wiki (`Venturus`)",
    "",
    "Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see https://coloradostartups.org/angel-investors/. Canonical consolidated MCP: https://coloradostartups.org/mcp/leaderbeard.",
    "",
    "```mermaid",
    "flowchart LR",
    `  DIR["🏦 ${stats.total} Verified Investment Firms<br/>(A to Z, First-Party HTTPS)"] --> CFG["⚙️ leaderboard.config.yaml<br/>+ product.lock (Leaderbeard)"]`,
    '  IN["🌱 March Private D1 Intake<br/>Past-Year Colorado Capital ($)<br/>+ Verified Account & Turnstile Ratings"] -->|"Paul Verifies"| PUB["🏆 April Public Reveal<br/>Verified Ranges + 24m Decay Bayesian"]',
    '  PUB --> PURGE["🧹 90-Day Worker Purge<br/>Raw Deal Sheets Deleted"]',
    '  PUB --> WEB["🌐 coloradostartups.org/investors/"]',
    '  PUB --> MCP["🤖 Dual-Spec Venturus /mcp<br/>2026-07-28 + 2025-06-18"]',
    "  classDef priv fill:#FEF2F2,stroke:#DC2626,color:#7F1D1D",
    "  classDef pub fill:#ECFDF5,stroke:#059669,color:#065F46",
    "  classDef mcp fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95",
    "  class IN,PURGE priv",
    "  class DIR,CFG,PUB,WEB pub",
    "  class MCP mcp",
    "```",
    "",
    "## 📚 Wiki Pages",
    "",
    "| Page | Covers |",
    "| --- | --- |",
    "| [Home](Home) | Dataset snapshot, regions, investment firm types, headquarters, architecture guards, and Board `#23` links |",
    "| [Dual-Pillar Scoring](Dual-Pillar-Scoring) | Past-year verified Colorado-only amount invested (`$`), 90-day Proof Vault purge, and 7-criteria Bayesian Investor Karma |",
    "| [Venturus MCP](Venturus-MCP) | Dual-spec `2026-07-28` (`server/discover`) and `2025-06-18` (`initialize`), stdio, and OIDC registry |",
    "",
    "## 📊 Dataset Snapshot",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| Current edition | \`${bundle.edition}\` (unranked \`${bundle.kind}\`, A to Z) |`,
    `| Verified investment firms | ${stats.total} |`,
    `| First-party official sources | ${sourceCount} |`,
    `| Street-pinned coordinates | ${streetPinnedCount} / ${stats.total} |`,
    `| Investment firm types | ${activeTypeCount} |`,
    `| Distinct Colorado headquarters | ${hqEntries.length} |`,
    `| Fan Favorites | \`${fanSeed.status}\` (${fanSeed.entries.length} entries, quorum \`N >= ${fanSeed.min_ratings}\`) |`,
    "| Next verified reveal | Early April verified edition ranking firms by past-year verified Colorado-only amount invested (`$`). |",
    `| Upstream engine pin | \`${lock.upstream}@${shortCommit}\` |`,
    "",
    "## 🗺️ Regions",
    "",
    "| Region | Firms |",
    "| --- | ---: |",
    ...regionRows,
    "",
    "## 🏦 Investment Firm Types",
    "",
    "| Investment Firm Type | Firms |",
    "| --- | ---: |",
    ...typeRows,
    "",
    "## 🏙️ Headquarters",
    "",
    `Cities with 2 or more listed firms across ${hqEntries.length} distinct headquarters.`,
    "",
    "| City | Firms |",
    "| --- | ---: |",
    ...topHqRows,
    "",
    "## 🏗️ Architecture & Guards",
    "",
    "| Layer | Role | Guard |",
    "| --- | --- | --- |",
    "| Single live host | `coloradostartups.org` (`coloradostartups-site` Worker + `coloradostartups` D1) | Canonical feed published from `dist/investors.json` and `dist/stats.json` |",
    "| Reference template (`worker/`) | Reusable Cloudflare Worker + D1 (`0001_init.sql` + `0002_account_unique_ratings.sql`) | `UNIQUE(target_id, rater_hash)`, `GET /api/ratings/mine`, and Proof Vault with `90`-day raw purge |",
    "| Community config (`leaderboard.config.yaml`) | `investors` topic, `Venturus` Hero Agent, March intake, April reveal | `90`-day raw purge, `C = 3.0`, `m = 10`, `24`-month decay, `top-public` |",
    "| Dual-spec MCP (`mcp/`) | `https://coloradostartups.org/mcp/venturus` (`io.github.Colorado-Startups/venturus`) | `2026-07-28` + `2025-06-18`, offline `mcp/stdio-server.ts` |",
    "| Automated wiki mirror | `.github/workflows/wiki.yml` | Mirrors `docs/wiki/` on every push to `main` touching `docs/wiki/**` |",
    "| `#rate-karma` quest hook | `karma-investors` (`karma_investors` in D1) | Verified Colorado Startups account required via `X-CS-Verified-Session`; one active rating per investor per account, updatable anytime, prefilled via `GET /api/ratings/mine`, at `coloradostartups.org/investors/rate/#rate-karma` |",
    "",
    "## 🎯 Project Board & Trackers",
    "",
    "| Tracker | Link |",
    "| --- | --- |",
    "| Board `#23` | [Investment Firms Leaderboard Project Board](https://github.com/orgs/Colorado-Startups/projects/23) |",
    "| Issue `#6` | [March 2027 verified past-year Colorado-only capital deployed intake cycle](https://github.com/Colorado-Startups/investor-leaderboard/issues/6) |",
    "| Issue `#7` | [Publish Bayesian 7-criteria Investor Karma once N >= 5 quorum is met](https://github.com/Colorado-Startups/investor-leaderboard/issues/7) |",
    "| Verification and 90-day purge runbook | [ops/runbooks/promote-submissions.md](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md) |",
    "| All Issues | [Repository Issues](https://github.com/Colorado-Startups/investor-leaderboard/issues) |",
    "| Live leaderboard | [coloradostartups.org/investors/](https://coloradostartups.org/investors/) |",
    "| Individual Angel Investors | [coloradostartups.org/angel-investors/](https://coloradostartups.org/angel-investors/) ([`Colorado-Startups/angel-investor-leaderboard`](https://github.com/Colorado-Startups/angel-investor-leaderboard)) |",
    "| Consolidated MCP | [coloradostartups.org/mcp/leaderbeard](https://coloradostartups.org/mcp/leaderbeard) |",
    "| Upstream engine | [Leaderbeard Wiki](https://github.com/Colorado-Startups/leaderbeard/wiki) |",
    "| Guildalf Community Gate | [Project #30](https://github.com/orgs/Colorado-Startups/projects/30) |",
    "",
  ];

  return lines.join("\n");
}

export function renderWikiSidebar(
  bundle: InvestorBundle,
  stats: InvestorStats,
): string {
  const typeCount = Object.values(stats.by_type).filter((count) => count > 0).length;
  const lines: string[] = [
    "# 💎 Investment Firms Leaderboard (`Venturus`)",
    "",
    `${stats.total} firms across ${typeCount} investment firm types (\`${bundle.edition}\`, unranked).`,
    "",
    "## 🧭 Navigate",
    "- [🏠 Home](Home)",
    "- [📊 Dual-Pillar Scoring](Dual-Pillar-Scoring)",
    "- [🤖 Venturus MCP](Venturus-MCP)",
    "- [🎯 Project board #23](https://github.com/orgs/Colorado-Startups/projects/23)",
    "- [🐛 Issues](https://github.com/Colorado-Startups/investor-leaderboard/issues)",
    "- [📦 Code and docs](https://github.com/Colorado-Startups/investor-leaderboard)",
    "- [🌐 Live leaderboard](https://coloradostartups.org/investors/)",
    "- [🪽 Angel Investors](https://coloradostartups.org/angel-investors/)",
    "- [🔌 Consolidated MCP](https://coloradostartups.org/mcp/leaderbeard)",
    "- [🔌 Venturus MCP](https://coloradostartups.org/connect/#venturus)",
    "",
    "## 🏛️ Ecosystem Hubs",
    "- [🏔️ Website](https://github.com/Colorado-Startups/website/wiki)",
    "- [🧔 Leaderbeard Engine](https://github.com/Colorado-Startups/leaderbeard/wiki)",
    "- [🚀 Startup Leaderboard](https://github.com/Colorado-Startups/startup-leaderboard/wiki)",
    "- [🏅 Sponsor Leaderboard](https://github.com/Colorado-Startups/sponsor-leaderboard/wiki)",
    "- [🧑‍🏫 Mentor Leaderboard](https://github.com/Colorado-Startups/mentor-leaderboard/wiki)",
    "- [🛠️ Contributor Leaderboard](https://github.com/Colorado-Startups/contributor-leaderboard/wiki)",
    "- [📅 Events](https://github.com/Colorado-Startups/events/wiki)",
    "- [🧭 Resources](https://github.com/Colorado-Startups/resources/wiki)",
    "- [🪙 Perks](https://github.com/Colorado-Startups/perks/wiki)",
    "- [🏰 Guildalf Community](https://github.com/Colorado-Startups/guildalf/wiki)",
    "",
  ];

  return lines.join("\n");
}

export function writeOrCheckWiki(root: string, checkOnly: boolean): string[] {
  const bundle = loadJson<InvestorBundle>(path.join(root, "dist", "investors.json"));
  const stats = loadJson<InvestorStats>(path.join(root, "dist", "stats.json"));
  const fanSeed = loadJson<FanFavoritesSeed>(path.join(root, "data", "fan-favorites", "2026-seed.json"));
  const lock = loadJson<ProductLock>(path.join(root, "product.lock"));

  const outputs: ReadonlyArray<readonly [string, string]> = [
    [path.join(root, "docs", "wiki", "Home.md"), renderWikiHome(bundle, stats, fanSeed, lock)],
    [path.join(root, "docs", "wiki", "_Sidebar.md"), renderWikiSidebar(bundle, stats)],
  ];

  const findings: string[] = [];
  for (const [filePath, wanted] of outputs) {
    const rel = path.relative(root, filePath).split(path.sep).join("/");
    if (checkOnly) {
      if (!fs.existsSync(filePath)) {
        findings.push(`${rel}: missing; run node scripts/generate_wiki.ts`);
      } else if (readText(filePath).replace(/\r\n/g, "\n") !== wanted) {
        findings.push(`${rel}: stale; run node scripts/generate_wiki.ts`);
      }
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, wanted, "utf8");
    }
  }
  return findings;
}

export function main(argv: readonly string[]): number {
  const args = argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.log("  node scripts/generate_wiki.ts          write docs/wiki/Home.md and docs/wiki/_Sidebar.md");
    console.log("  node scripts/generate_wiki.ts --check  verify generated wiki files are current");
    return 2;
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.dirname(here);
  const checkOnly = args.length === 1 && args[0] === "--check";

  try {
    const findings = writeOrCheckWiki(root, checkOnly);
    for (const finding of findings) {
      console.log(`wiki: ${finding}`);
    }
    if (findings.length > 0) {
      console.log(`wiki: ${findings.length} finding(s)`);
      return 1;
    }
    const action = checkOnly ? "current" : "built";
    console.log(`wiki: clean; generated wiki files ${action}`);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`wiki: could not check: ${message} (infrastructure, not a finding)`);
    return 2;
  }
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = main(process.argv);
}
