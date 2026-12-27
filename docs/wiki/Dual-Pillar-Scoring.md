# 📊 Dual-Pillar Scoring

Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see https://coloradostartups.org/angel-investors/. Canonical consolidated MCP: https://coloradostartups.org/mcp/leaderbeard.

```mermaid
flowchart LR
  L1["Layer 1: Verified Investor Directory (A to Z, unranked)"] --> Q["2D Capital Proof ($) x Investor Karma Standings"]
  L2["Layer 2: Past-Year Verified Colorado-Only Amount Invested ($) (March -> April, 90d purge)"] --> Q
  L3["Layer 3: Investor Karma (7 criteria, C=3.0, m=10, 24m decay, N>=5 top-public)"] --> Q
  classDef blue fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  classDef green fill:#DCFCE7,stroke:#16A34A,color:#14532D
  class L1,L2,L3 blue
  class Q green
```

## 💰 Pillar 1: Past-Year Verified Colorado-Only Amount Invested (`$`)

| Rule | Policy |
| --- | --- |
| Window | Past `1` year verified USD deployed into companies headquartered in Colorado at the time of investment |
| Out-of-state deals | Excluded and rejected at Proof Vault intake (`colorado_only = 1`) |
| Intake month | March via private Cloudflare D1 intake (`/api/proof/intake`) |
| Reveal month | Early April after Paul verifies qualifying deployments |
| Raw retention | All raw deal sheets purge `90` days post-publish (`/api/proof/purge` and weekly cron) while preserving banded public ranges (`formatProofRangeUsd`, [`promote-submissions.md`](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md)) |
| Git boundary | Zero raw deal sheets, contracts, or unverified dollar totals enter git |

## ⭐ Pillar 2: Investor Karma (7 Criteria)

| Parameter | Value | Purpose |
| --- | ---: | --- |
| Prior Mean (`C`) | `3.00` | Fixed midpoint so hidden caution rows never shift public standings |
| Shrinkage Weight (`m`) | `10` | Dampens small sample spikes |
| Recency Half-Life | `24` months | Exponential decay (`0.5^(months/24)`) keeps scores current |
| Public Quorum (`N`) | `5` | Minimum account-verified ratings required before any tier publishes |
| Visibility Mode | `top-public` | Top `3` tiers publish; `< 2.80` tiers stay member-gated on Guildalf |
| Verification | `Account + Turnstile` | Verified Colorado Startups account (`X-CS-Verified-Session` with immutable `sub`, `UNIQUE(target_id, rater_hash)`) plus Cloudflare Turnstile |
| Rate Anchor & Quest Hook | `#rate-karma` | `karma-investors` (`karma_investors` in D1) at `https://coloradostartups.org/investors/rate/#rate-karma`; one active rating per investor per account, updatable anytime, prefilled via `GET /api/ratings/mine` |

### Seven Investor Karma Criteria (`sum = 1.00`)

| Criterion ID | Label | 1 to 5 Scale | Weight |
| --- | --- | --- | ---: |
| `founder_friendliness` | Clean Terms & Fair Play | 1: Predatory traps · 5: Textbook founder-friendly | `0.20` |
| `process_speed` | Fast No, Clear Yes | 1: Ghosted for months · 5: Clear decision on schedule | `0.15` |
| `post_invest_support` | In-the-Trenches Backup | 1: Vanishes post-wire · 5: First call when things break | `0.15` |
| `colorado_commitment` | Colorado Roots & Good | 1: Flyover tourist · 5: Shows up for local founders | `0.15` |
| `domain_insight` | Smart Money | 1: Generic MBA cliches · 5: Sharp sector edge | `0.15` |
| `follow_on_network` | Follow-On Firepower | 1: Dead-end cap table · 5: Opens next-round doors | `0.10` |
| `communication_trust` | Straight Shooter | 1: Boardroom politics · 5: Radical candor and trust | `0.10` |

### Five Karma Tiers

| Tier ID | Label | Mascot | Score range | Public in `top-public` |
| --- | --- | --- | --- | --- |
| `peak-backer` | Backer Titan | Titan | `4.30` to `5.00` | Yes |
| `basecamp-ally` | Ally Dwarf | Dwarf | `3.60` to `4.29` | Yes |
| `trail-partner` | Partner Gnome | Gnome | `2.80` to `3.59` | Yes |
| `rocky-path` | Slow-Walk Gremlin | Gremlin | `2.00` to `2.79` | No (member-gated) |
| `greedy-goblin` | Greedy Goblin | Goblin | `1.00` to `1.99` | No (member-gated) |
