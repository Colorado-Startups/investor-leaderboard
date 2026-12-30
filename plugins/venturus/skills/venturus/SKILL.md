# 🔎 Venturus | Investor discovery

| Identity | Access | Status |
| --- | --- | --- |
| Venturus is an AI-powered Hero Agent run by Colorado Startups. | Read-only MCP | Initial directory is unranked. |

```mermaid
flowchart LR
  F[Founder question] --> S[Search and match] --> P[Official firm profile]
  P --> D[Unranked directory]
  D --> R[Verified Colorado-only capital track, when published]
```

| Region input | Accepted slugs |
| --- | --- |
| `region` | `photon-mountain`, `fluxon-ridge`, `plasma-prairie`, `neuron-basin`, `graviton-upland`, `therma-mesa`, `zeolite-plateau`, `elsewhere` |

| Tool | Use |
| --- | --- |
| `search_investors` | Filter public profiles by name, sector, city, region, stage, or type. |
| `match_investor` | Find stage, sector, and region overlap without claiming investment fit. |
| `top_deployers` | Return no ranks until verified qualifying deployment data is published. |
| `investor_fan_favorites` | Return published aggregates only when the minimum verified rating count is met. |
| `investor_profile` | Retrieve a single public profile and official sources. |

Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investor Leaderboard data. Do not infer a firm's deployment, current availability, or endorsement from a directory listing. The remote endpoint is a registry target, not proof of a live deployment. Local offline access uses `node mcp/stdio-server.ts` against tracked `dist/investors.json`.
