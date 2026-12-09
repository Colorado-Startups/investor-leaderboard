# 🌄 Colorado Investor Leaderboard

```mermaid
flowchart LR
  S[Official investor websites] --> D[42 firm directory: A to Z]
  D --> V[Venturus: AI agent run by Colorado Startups]
  V --> F[Founder discovery]
  M[Private March D1 submissions] --> P[Paul verifies Colorado-only deployments]
  P --> A[Early April verified capital edition]
  R[Verified community ratings] --> B[Bayesian Fan Favorites]
```

## 🗺️ Locked Colorado Startups regions

| Region slug | Domain | Coverage |
| --- | --- | --- |
| `photon-mountain` | [photonmountain.co](https://photonmountain.co) | Boulder, Golden, Arvada, Denver |
| `space-peak` | [spacepeak.co](https://spacepeak.co) | Colorado Springs, Fountain |
| `fusion-canyon` | [fusioncanyon.co](https://fusioncanyon.co) | Fort Collins, Loveland, Windsor |
| `genome-basin` | [genomebasin.co](https://genomebasin.co) | Fitzsimons / CU Anschutz |
| `aero-plateau` | [aeroplateau.co](https://aeroplateau.co) | DIA / CASP through Aurora to Centennial Airport |
| `therma-mesa` | [thermamesa.co](https://thermamesa.co) | Durango / Southwest Colorado |

`elsewhere` is the fallback slug outside the six locked regions.

| 📊 Track | Measure | Publication rule |
| --- | --- | --- |
| Colorado-Only Capital Deployed | Verified three-year USD invested into Colorado-headquartered companies. Out-of-state investments are excluded. | March private D1 form, Paul verifies, early April ranking. Raw deal sheets are purged ninety days after publication. |
| Fan Favorites | Seven founder and community criteria, each rated from one to five. | Turnstile and one-click email verification. Bayesian prior of three with `m = 10`; at least ten verified ratings before an aggregate is eligible. |

| Edition | Firms | Status |
| --- | ---: | --- |
| [2026 directory](data/editions/2026-directory.yaml) | 42 | Unranked `honorees`, alphabetical, published 2026-12-09. |
| Verified April edition | Not published | No deployment totals or firm ranks are inferred. |
| [Fan Favorites seed](data/fan-favorites/2026-seed.json) | 0 eligible entries | Collecting, not a ranked list. |

## 🔌 Venturus MCP | Seven desktop connect cards

**Venturus is an AI agent run by Colorado Startups.** Its tools are read-only: `search_investors`, `match_investor`, `top_deployers`, `investor_fan_favorites`, and `investor_profile`.

| Mode | Connection | Availability |
| --- | --- | --- |
| Remote | `https://coloradostartups.org/mcp/venturus` | Keyless Streamable HTTP, pending separate deployment. |
| Local Offline | `python3 -I scripts/validate_and_build.py && node mcp/stdio-server.mjs` | Available now over stdio. |

| Desktop app | Connect card for a deployed remote endpoint |
| --- | --- |
| Claude | Claude Code: `claude mcp add --transport http venturus https://coloradostartups.org/mcp/venturus`; Claude Desktop: add a custom MCP connector with that URL. |
| OpenCode | `opencode mcp add venturus --url https://coloradostartups.org/mcp/venturus`, or in `opencode.jsonc` under `mcp.servers`: `{"mcp":{"servers":{"venturus":{"type":"remote","url":"https://coloradostartups.org/mcp/venturus","oauth":false}}}}`. |
| Devin Desktop | `devin mcp add -s user venturus https://coloradostartups.org/mcp/venturus`, or `mcpServers.venturus` in `~/.config/devin/mcp_config.json`. |
| Zed | Settings > AI > MCP Servers > Add Remote Server: name `venturus`, remote URL. Or add `"venturus": {"url":"https://coloradostartups.org/mcp/venturus"}` under `context_servers` in settings. |
| Goose | Sidebar > Extensions > Add custom extension: name `venturus`, type `Streamable HTTP`, URL `https://coloradostartups.org/mcp/venturus`. |
| Copilot Desktop | VS Code `.vscode/mcp.json`: `{"servers":{"venturus":{"type":"http","url":"https://coloradostartups.org/mcp/venturus"}}}`. Copilot Global `~/.copilot/mcp-config.json`: `{"mcpServers":{"venturus":{"type":"http","url":"https://coloradostartups.org/mcp/venturus"}}}`. |
| Gemini Desktop | `gemini mcp add -t http venturus https://coloradostartups.org/mcp/venturus`, or `{"mcpServers":{"venturus":{"httpUrl":"https://coloradostartups.org/mcp/venturus"}}}` in `~/.gemini/settings.json`. |

For local stdio, point any compatible app to `node` with the absolute path to `mcp/stdio-server.mjs` and this repository as working directory. The server reads generated `dist/investors.json`; the directory and initial aggregates contain no rankings. Venturus is an AI agent run by Colorado Startups in both modes.

## 🧭 Public data and project board

| Resource | Action |
| --- | --- |
| [Project Board #23](https://github.com/orgs/Colorado-Startups/projects/23) | Track work. |
| [Investor records](data/investors/) | Official first-party HTTPS sources only. |
| [Two-track rubric](rubric/tracks.json) | Machine-readable qualification and rating rules. |
| [Contributing](CONTRIBUTING.md) | Suggest a firm or correct a public fact. |

```sh
python3 -I tools/checks.py --self-test
python3 -I tools/checks.py
python3 -I scripts/validate_and_build.py --check
python3 -I scripts/test_investors.py
python3 -I scripts/validate_and_build.py
node --test mcp/test-stdio.mjs
```

The first four commands validate inputs; the build emits ignored `dist/investors.json` and `dist/stats.json`. No private forms, raw deal sheets, personal contact data, or keys belong here. Directory inclusion does not claim a recent investment or endorsement.
