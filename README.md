# 🌄 Colorado Investment Firms Leaderboard

Scope: Colorado investment firms (VCs, micro-VCs, angel groups, family offices, corporate VCs, growth equity, impact funds, and accelerators). For individual angels writing personal checks, see the [Colorado Angel Investors Leaderboard](https://coloradostartups.org/angel-investors/) ([`Colorado-Startups/angel-investor-leaderboard`](https://github.com/Colorado-Startups/angel-investor-leaderboard)). Canonical consolidated MCP across all Colorado Startups leaderboards: [`https://coloradostartups.org/mcp/leaderbeard`](https://coloradostartups.org/mcp/leaderbeard).

```mermaid
flowchart LR
  S[Official investment firm websites] --> D[107 firm directory: A to Z]
  D --> V[Venturus: AI-powered Hero Agent run by Colorado Startups]
  V --> F[Founder discovery]
  M[Private March D1 submissions] --> P[Paul verifies Colorado-only deployments]
  P --> A[Early April verified capital edition]
  R[Verified community ratings] --> B[Bayesian Fan Favorites]
```

## 🗺️ Locked Colorado Startups regions

| Region slug | Domain | Coverage |
| --- | --- | --- |
| `photon-mountain` | `photonmountain.co` | Boulder, Golden, Arvada, Denver |
| `fluxon-ridge` | `fluxon-ridge.coloradostartups.org` | Colorado Springs, Fountain |
| `plasma-prairie` | `plasma-prairie.coloradostartups.org` | Fort Collins, Loveland, Windsor |
| `neuron-basin` | `neuron-basin.coloradostartups.org` | Fitzsimons / CU Anschutz |
| `graviton-upland` | `graviton-upland.coloradostartups.org` | DIA / CASP through Aurora to Centennial Airport |
| `therma-mesa` | `thermamesa.co` | Durango / Southwest Colorado |
| `zeolite-plateau` | `zeolite-plateau.coloradostartups.org` | Grand Junction / Fruita / Palisade |

`elsewhere` is the fallback slug outside the seven locked regions.

| 📊 Track | Measure | Publication rule |
| --- | --- | --- |
| Past-Year Amount Invested (`$`) | Verified past-year USD invested into Colorado-headquartered companies. Out-of-state investments are excluded. | March private D1 form, Paul verifies, early April ranking. Raw deal sheets are purged ninety days after publication. |
| Fan Favorites | Seven founder and community criteria, each rated from one to five. | Verified Colorado Startups account required (one active rating per investor per account, updatable anytime) plus Cloudflare Turnstile. Bayesian prior `C = 3.0` with `m = 10`, `24`-month half-life decay, `N >= 5` public quorum, and `top-public` 5-tier rubric (`Backer Titan` to `Greedy Goblin`). Anchor: `#rate-karma` (`karma-investors` / `karma_investors`) at `https://coloradostartups.org/investors/rate/#rate-karma`. |

| Edition | Firms | Status |
| --- | ---: | --- |
| [2026 directory](data/editions/2026-directory.yaml) | 107 | Unranked `honorees`, alphabetical, expanded 2026-12-26 (59 geocoded). |
| Verified April edition | Not published | No deployment totals or firm ranks are inferred. |
| [Fan Favorites seed](data/fan-favorites/2026-seed.json) | 0 eligible entries | Collecting, not a ranked list. |

## 🔌 Venturus MCP | Seven desktop connect cards

**Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see [coloradostartups.org/angel-investors/](https://coloradostartups.org/angel-investors/). Canonical consolidated MCP: [coloradostartups.org/mcp/leaderbeard](https://coloradostartups.org/mcp/leaderbeard)** ([`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154). Its tools are read-only: `search_investors`, `match_investor`, `top_deployers`, `investor_fan_favorites`, and `investor_profile`.

| Mode | Connection | Availability |
| --- | --- | --- |
| Consolidated Remote | `https://coloradostartups.org/mcp/leaderbeard` | Canonical single endpoint serving all Colorado Startups leaderboards. |
| Dedicated Remote | `https://coloradostartups.org/mcp/venturus` | Cloudflare Worker in `worker/` serving dual-spec Streamable HTTP (`2026-07-28` `server/discover` and `2025-06-18` `initialize`). |
| Local Offline | `node mcp/stdio-server.ts` | Available now over stdio against tracked `dist/investors.json`. |

| Desktop app | Live remote connect card (`https://coloradostartups.org/mcp/venturus`) |
| --- | --- |
| Claude | Claude Code: `claude mcp add --transport http venturus https://coloradostartups.org/mcp/venturus`; Claude Desktop: add a custom MCP connector with that URL. |
| OpenCode | `opencode mcp add venturus --url https://coloradostartups.org/mcp/venturus`, or in `opencode.jsonc` under `mcp.servers`: `{"mcp":{"servers":{"venturus":{"type":"remote","url":"https://coloradostartups.org/mcp/venturus","oauth":false}}}}`. |
| Devin Desktop | `devin mcp add -s user venturus https://coloradostartups.org/mcp/venturus`, or `mcpServers.venturus` in `~/.config/devin/mcp_config.json`. |
| Zed | Settings > AI > MCP Servers > Add Remote Server: name `venturus`, remote URL. Or add `"venturus": {"url":"https://coloradostartups.org/mcp/venturus"}` under `context_servers` in settings. |
| Goose | Sidebar > Extensions > Add custom extension: name `venturus`, type `Streamable HTTP`, URL `https://coloradostartups.org/mcp/venturus`. |
| Copilot Desktop | VS Code `.vscode/mcp.json`: `{"servers":{"venturus":{"type":"http","url":"https://coloradostartups.org/mcp/venturus"}}}`. Copilot Global `~/.copilot/mcp-config.json`: `{"mcpServers":{"venturus":{"type":"http","url":"https://coloradostartups.org/mcp/venturus"}}}`. |
| Gemini Desktop | `gemini mcp add -t http venturus https://coloradostartups.org/mcp/venturus`, or `{"mcpServers":{"venturus":{"httpUrl":"https://coloradostartups.org/mcp/venturus"}}}` in `~/.gemini/settings.json`. |

For local stdio today, point any compatible app to `node` with the absolute path to `mcp/stdio-server.ts` and this repository as working directory. The server reads tracked `dist/investors.json`; the directory and initial aggregates contain no rankings. Venturus is an AI-powered Hero Agent run by Colorado Startups in both modes.

## 🧭 Public data and project board

| Resource | Action |
| --- | --- |
| [Individual Angel Investors](https://coloradostartups.org/angel-investors/) | Individual angels writing personal checks ([`Colorado-Startups/angel-investor-leaderboard`](https://github.com/Colorado-Startups/angel-investor-leaderboard)). |
| [Consolidated Leaderbeard MCP](https://coloradostartups.org/mcp/leaderbeard) | Canonical remote MCP endpoint across all Colorado Startups leaderboards. |
| [Project Board #23](https://github.com/orgs/Colorado-Startups/projects/23) | Track features & roadmap. |
| [Repository Issues](https://github.com/Colorado-Startups/investor-leaderboard/issues) | Track bugs, fixes, and March/Karma blockers. |
| [Visual Wiki](https://github.com/Colorado-Startups/investor-leaderboard/wiki) | Architecture, scoring math, and Venturus MCP docs. |
| [Investor records](data/investors/) | Official first-party HTTPS sources only. |
| [Two-track rubric](rubric/tracks.json) | Machine-readable qualification and rating rules. |
| [Contributing](CONTRIBUTING.md) | Suggest a firm or correct a public fact. |

```sh
npx tsc --noEmit
node tools/checks.ts --self-test
node tools/checks.ts
node scripts/validate_and_build.ts --self-test
node scripts/validate_and_build.ts --check
node scripts/generate_wiki.ts --check
node --test scripts/test_investors.ts
node --test mcp/test-stdio.ts
node --test worker/test/worker.test.ts
```

The check commands validate inputs and verify tracked `dist/investors.json` and `dist/stats.json` are up to date; run `node scripts/validate_and_build.ts` to rebuild `dist/` after investor data edits. No private forms, raw deal sheets, personal contact data, or keys belong here. Directory inclusion does not claim a recent investment or endorsement.
