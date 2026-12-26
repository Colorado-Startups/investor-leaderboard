# 💎 Investment Firms Leaderboard Wiki (`Venturus`)

Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see https://coloradostartups.org/angel-investors/. Canonical consolidated MCP: https://coloradostartups.org/mcp/leaderbeard.

```mermaid
flowchart LR
  DIR["🏦 93 Verified Investment Firms<br/>(A to Z, First-Party HTTPS)"] --> CFG["⚙️ leaderboard.config.yaml<br/>+ product.lock (Leaderbeard)"]
  IN["🌱 March Private D1 Intake<br/>Past-Year Colorado Capital ($)<br/>+ Verified Account & Turnstile Ratings"] -->|"Paul Verifies"| PUB["🏆 April Public Reveal<br/>Verified Ranges + 24m Decay Bayesian"]
  PUB --> PURGE["🧹 90-Day Worker Purge<br/>Raw Deal Sheets Deleted"]
  PUB --> WEB["🌐 coloradostartups.org/investors/"]
  PUB --> MCP["🤖 Dual-Spec Venturus /mcp<br/>2026-07-28 + 2025-06-18"]
  classDef priv fill:#FEF2F2,stroke:#DC2626,color:#7F1D1D
  classDef pub fill:#ECFDF5,stroke:#059669,color:#065F46
  classDef mcp fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95
  class IN,PURGE priv
  class DIR,CFG,PUB,WEB pub
  class MCP mcp
```

## 📚 Wiki Pages

| Page | Covers |
| --- | --- |
| [Home](Home) | Dataset snapshot, regions, investment firm types, headquarters, architecture guards, and Board `#23` links |
| [Dual-Pillar Scoring](Dual-Pillar-Scoring) | Past-year verified Colorado-only amount invested (`$`), 90-day Proof Vault purge, and 7-criteria Bayesian Investor Karma |
| [Venturus MCP](Venturus-MCP) | Dual-spec `2026-07-28` (`server/discover`) and `2025-06-18` (`initialize`), stdio, and OIDC registry |

## 📊 Dataset Snapshot

| Metric | Value |
| --- | --- |
| Current edition | `2026-directory` (unranked `honorees`, A to Z) |
| Verified investment firms | 93 |
| First-party official sources | 111 |
| Street-pinned coordinates | 57 / 93 |
| Investment firm types | 8 |
| Distinct Colorado headquarters | 19 |
| Fan Favorites | `collecting` (0 entries, quorum `N >= 5`) |
| Next verified reveal | Early April verified edition ranking firms by past-year verified Colorado-only amount invested (`$`). |
| Upstream engine pin | `Colorado-Startups/leaderbeard@76d0bff` |

## 🗺️ Regions

| Region | Firms |
| --- | ---: |
| `photon-mountain` | 58 |
| `space-peak` | 2 |
| `fusion-canyon` | 1 |
| `genome-basin` | 13 |
| `aero-plateau` | 2 |
| `therma-caldera` | 3 |
| `helios-mesa` | 1 |
| `elsewhere` | 5 |
| `unassigned` | 8 |

## 🏦 Investment Firm Types

| Investment Firm Type | Firms |
| --- | ---: |
| `vc` | 59 |
| `growth-equity` | 11 |
| `family-office` | 8 |
| `angel-group` | 4 |
| `impact-fund` | 4 |
| `accelerator` | 3 |
| `micro-vc` | 3 |
| `corporate-vc` | 1 |

## 🏙️ Headquarters

Cities with 2 or more listed firms across 19 distinct headquarters.

| City | Firms |
| --- | ---: |
| Denver | 42 |
| Boulder | 30 |
| Littleton | 3 |
| Colorado Springs | 2 |
| Durango | 2 |

## 🏗️ Architecture & Guards

| Layer | Role | Guard |
| --- | --- | --- |
| Single live host | `coloradostartups.org` (`coloradostartups-site` Worker + `coloradostartups` D1) | Canonical feed published from `dist/investors.json` and `dist/stats.json` |
| Reference template (`worker/`) | Reusable Cloudflare Worker + D1 (`0001_init.sql` + `0002_account_unique_ratings.sql`) | `UNIQUE(target_id, rater_hash)`, `GET /api/ratings/mine`, and Proof Vault with `90`-day raw purge |
| Community config (`leaderboard.config.yaml`) | `investors` topic, `Venturus` Hero Agent, March intake, April reveal | `90`-day raw purge, `C = 3.0`, `m = 10`, `24`-month decay, `top-public` |
| Dual-spec MCP (`mcp/`) | `https://coloradostartups.org/mcp/venturus` (`io.github.Colorado-Startups/venturus`) | `2026-07-28` + `2025-06-18`, offline `mcp/stdio-server.ts` |
| Automated wiki mirror | `.github/workflows/wiki.yml` | Mirrors `docs/wiki/` on every push to `main` touching `docs/wiki/**` |
| `#rate-karma` quest hook | `karma-investors` (`karma_investors` in D1) | Verified Colorado Startups account required via `X-CS-Verified-Session`; one active rating per investor per account, updatable anytime, prefilled via `GET /api/ratings/mine`, at `coloradostartups.org/investors/rate/#rate-karma` |

## 🎯 Project Board & Trackers

| Tracker | Link |
| --- | --- |
| Board `#23` | [Investment Firms Leaderboard Project Board](https://github.com/orgs/Colorado-Startups/projects/23) |
| Issue `#6` | [March 2027 verified past-year Colorado-only capital deployed intake cycle](https://github.com/Colorado-Startups/investor-leaderboard/issues/6) |
| Issue `#7` | [Publish Bayesian 7-criteria Investor Karma once N >= 5 quorum is met](https://github.com/Colorado-Startups/investor-leaderboard/issues/7) |
| Verification and 90-day purge runbook | [ops/runbooks/promote-submissions.md](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md) |
| All Issues | [Repository Issues](https://github.com/Colorado-Startups/investor-leaderboard/issues) |
| Live leaderboard | [coloradostartups.org/investors/](https://coloradostartups.org/investors/) |
| Individual Angel Investors | [coloradostartups.org/angel-investors/](https://coloradostartups.org/angel-investors/) ([`Colorado-Startups/angel-investor-leaderboard`](https://github.com/Colorado-Startups/angel-investor-leaderboard)) |
| Consolidated MCP | [coloradostartups.org/mcp/leaderbeard](https://coloradostartups.org/mcp/leaderbeard) |
| Upstream engine | [Leaderbeard Wiki](https://github.com/Colorado-Startups/leaderbeard/wiki) |
| Guildalf Community Gate | [Project #30](https://github.com/orgs/Colorado-Startups/projects/30) |
