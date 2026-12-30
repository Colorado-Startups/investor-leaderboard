# 🤖 Venturus MCP

Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see https://coloradostartups.org/angel-investors/. Canonical consolidated MCP: https://coloradostartups.org/mcp/leaderbeard.

```mermaid
flowchart LR
  S1["MCP 2026-07-28 (server/discover)"] --> CORE["Shared Pure TypeScript mcp/core.ts"]
  S2["MCP 2025-06-18 (initialize)"] --> CORE
  CORE --> HTTP["Cloudflare Worker /mcp + /mcp/venturus"]
  CORE --> STDIO["Offline Stdio Server (mcp/stdio-server.ts)"]
  CORE --> REG["MCP Registry (io.github.Colorado-Startups/venturus)"]
  classDef mcp fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95
  classDef edge fill:#EFF6FF,stroke:#2563EB,color:#1E3A8A
  class S1,S2,CORE mcp
  class HTTP,STDIO,REG edge
```

## 🔌 Protocol Support

| Spec revision | Handshake method | Transport |
| --- | --- | --- |
| `2026-07-28` | `server/discover` | Streamable HTTP (`POST /mcp`, `POST /mcp/venturus`) and Stdio |
| `2025-06-18` (plus `2025-11-25`, `2025-03-26`, `2024-11-05`) | `initialize` | Streamable HTTP (`POST /mcp`, `POST /mcp/venturus`) and Stdio |

## 🛠️ Five Read-Only Tools

| Tool | Purpose |
| --- | --- |
| `search_investors` | Filter verified directory firms by query, city, locked region slug, stage, or investor type |
| `match_investor` | Match firms to founder stage, sector, and Colorado Startups region slug |
| `top_deployers` | Query honest status and window rules for the past-year Colorado-only capital deployed track |
| `investor_fan_favorites` | Query D1-backed 7-criteria Bayesian and 24-month decayed Fan Favorites standings |
| `investor_profile` | Fetch public first-party details and sources for one investor ID |

## 🗺️ Seven Locked Regions + Elsewhere

| Slug | Domain | Coverage |
| --- | --- | --- |
| `photon-mountain` | `photonmountain.co` | North and West Denver, Boulder, Golden, Arvada, and surrounding suburbs |
| `fluxon-ridge` | `fluxon-ridge.coloradostartups.org` | Colorado Springs, Fountain |
| `plasma-prairie` | `plasma-prairie.coloradostartups.org` | Fort Collins, Loveland, Windsor |
| `neuron-basin` | `neuron-basin.coloradostartups.org` | South and Central Denver, Fitzsimons / CU Anschutz (Aurora), Englewood, Lakewood, Littleton, and surrounding suburbs |
| `graviton-upland` | `graviton-upland.coloradostartups.org` | DIA / CASP through Aurora to Centennial Airport (Centennial, Lone Tree, and surrounding suburbs) |
| `therma-mesa` | `thermamesa.co` | Durango / Southwest Colorado |
| `zeolite-plateau` | `zeolite-plateau.coloradostartups.org` | Grand Junction / Fruita / Palisade |
| `elsewhere` | none | Colorado communities outside the 7 locked regions |

## 🏷️ Registry Identity

| Field | Value |
| --- | --- |
| Registry name | `io.github.Colorado-Startups/venturus` |
| Canonical consolidated MCP URL | `https://coloradostartups.org/mcp/leaderbeard` |
| Dedicated remote Streamable HTTP URL | `https://coloradostartups.org/mcp/venturus` |
| Individual angel investors | `https://coloradostartups.org/angel-investors/` (`Colorado-Startups/angel-investor-leaderboard`) |
| Auth model | Public read-only (`/.well-known/oauth-protected-resource`, `scopes_supported: ["mcp:read"]`) |
| Local test suite | `node --test mcp/test-stdio.ts worker/test/worker.test.ts` |
