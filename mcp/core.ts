// Pure, dependency-free Venturus MCP definitions and read-only tool logic.
// Zero Node builtins or import.meta.url so Node stdio and Cloudflare Workers share one core.

export const DISCLOSURE = "Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see https://coloradostartups.org/angel-investors/. Canonical consolidated MCP: https://coloradostartups.org/mcp/leaderbeard." as const;

export const SERVER_ID = "io.github.Colorado-Startups/venturus" as const;

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const REGION_SLUGS = [
  "photon-mountain",
  "fluxon-ridge",
  "plasma-prairie",
  "neuron-basin",
  "graviton-upland",
  "therma-mesa",
  "zeolite-plateau",
  "elsewhere",
] as const;

export type RegionSlug = (typeof REGION_SLUGS)[number];

export const TOOL_NAMES = [
  "search_investors",
  "match_investor",
  "top_deployers",
  "investor_fan_favorites",
  "investor_profile",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface InvestorRecord {
  readonly id: string;
  readonly name: string;
  readonly website: string;
  readonly hq_city: string;
  readonly investor_type: string;
  readonly stages: readonly string[];
  readonly sectors: readonly string[];
  readonly description: string;
  readonly sources: readonly string[];
  readonly founded_year?: number;
  readonly check_size?: string;
  readonly aum_range?: string;
  readonly colorado_portfolio?: readonly string[];
  readonly region?: RegionSlug;
}

export interface InvestorDirectoryBundle {
  readonly edition: string;
  readonly kind: string;
  readonly investors: readonly InvestorRecord[];
}

export interface FanFavoritesSeed {
  readonly edition: string;
  readonly status: string;
  readonly min_ratings: number;
  readonly entries: readonly unknown[];
}

export interface ProofStandingsSeed {
  readonly status: string;
  readonly entries: readonly unknown[];
}

export interface ToolSchema {
  readonly type: "object";
  readonly additionalProperties: false;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required?: readonly string[];
}

export interface ToolDefinition {
  readonly name: ToolName;
  readonly description: string;
  readonly annotations: {
    readonly readOnlyHint: true;
    readonly destructiveHint: false;
    readonly idempotentHint: true;
    readonly openWorldHint: false;
  };
  readonly inputSchema: ToolSchema;
}

export interface JsonRpcRequest {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export const SERVER_INFO = {
  id: SERVER_ID,
  name: "venturus",
  title: "Venturus by Colorado Startups",
  version: "1.0.1",
  description: DISCLOSURE,
} as const;

const regionSchema = {
  type: "string",
  enum: [...REGION_SLUGS],
  description: `Colorado Startups region slug: ${REGION_SLUGS.join(", ")}`,
};

const TOOL_SCHEMAS: Record<
  ToolName,
  { readonly properties: Readonly<Record<string, unknown>>; readonly required?: readonly string[] }
> = {
  search_investors: {
    properties: {
      query: { type: "string" },
      city: { type: "string" },
      region: regionSchema,
      stage: { type: "string" },
      investor_type: { type: "string" },
    },
  },
  match_investor: {
    properties: {
      stage: { type: "string" },
      sector: { type: "string" },
      region: regionSchema,
    },
  },
  top_deployers: { properties: {} },
  investor_fan_favorites: { properties: {} },
  investor_profile: {
    properties: { id: { type: "string" } },
    required: ["id"],
  },
};

export const TOOLS: readonly ToolDefinition[] = TOOL_NAMES.map((name) => ({
  name,
  description: `${DISCLOSURE} Read-only ${name.replaceAll("_", " ")}.`,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    ...TOOL_SCHEMAS[name],
  },
}));

function norm(value: unknown): string {
  return String(value ?? "").toLowerCase().trim();
}

function matches(value: unknown, term: string | undefined): boolean {
  return !term || norm(value).includes(norm(term));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isToolName(value: unknown): value is ToolName {
  return typeof value === "string" && (TOOL_NAMES as readonly string[]).includes(value);
}

function isRegionSlug(value: string): value is RegionSlug {
  return (REGION_SLUGS as readonly string[]).includes(value);
}

export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : "2025-06-18";
}

export function createVenturusCore(
  directory: InvestorDirectoryBundle,
  favorites: FanFavoritesSeed,
  proofStandings?: ProofStandingsSeed,
): {
  runTool: (name: unknown, rawArgs: unknown) => Record<string, unknown>;
  handleMessage: (message: unknown) => JsonRpcResponse | null;
  handlePayload: (payload: unknown) => JsonRpcResponse | JsonRpcResponse[] | null;
} {
  if (directory.kind !== "honorees" || !Array.isArray(directory.investors)) {
    throw new Error("Invalid investor directory bundle");
  }
  const all = directory.investors;

  function runTool(name: unknown, rawArgs: unknown): Record<string, unknown> {
    if (!isToolName(name)) throw new Error("Unknown tool");
    if (!isRecord(rawArgs)) throw new Error("Arguments must be an object");

    const allowedProps = TOOL_SCHEMAS[name].properties;
    const args: Record<string, string> = {};
    for (const [key, val] of Object.entries(rawArgs)) {
      if (!Object.hasOwn(allowedProps, key)) throw new Error("Unknown argument");
      if (typeof val !== "string") throw new Error("Arguments must be strings");
      args[key] = val;
    }

    if (args.region !== undefined && !isRegionSlug(args.region)) {
      throw new Error(`region must be one of: ${REGION_SLUGS.join(", ")}`);
    }

    if (name === "top_deployers") {
      const entries = proofStandings?.entries ?? [];
      return {
        disclosure: DISCLOSURE,
        status: entries.length > 0 ? proofStandings?.status ?? "published" : "unavailable",
        kind: entries.length > 0 ? "ranked-ranges" : "honorees",
        collection_window: "March",
        reveal_window: "Early April",
        raw_deal_sheets_purge_days: 90,
        entries,
        note:
          entries.length > 0
            ? "Verified past-year Colorado-only amount invested ranges."
            : "No verified past-year Colorado-only capital ranking has been published.",
      };
    }

    if (name === "investor_fan_favorites") {
      const entries = favorites.entries ?? [];
      return {
        disclosure: DISCLOSURE,
        status: entries.length > 0 ? favorites.status : favorites.status,
        min_ratings: favorites.min_ratings,
        visibility_mode: "top-public",
        bayesian: { m: 10, prior_mean: 3.0 },
        recency_decay_half_life_months: 24,
        entries,
        note:
          entries.length > 0
            ? "Published Bayesian Investor Karma aggregates."
            : "No eligible verified rating aggregates have reached the public quorum.",
      };
    }

    if (name === "investor_profile") {
      if (!args.id) throw new Error("id is required");
      return {
        disclosure: DISCLOSURE,
        kind: "honorees",
        investor: all.find((x) => x.id === args.id) ?? null,
      };
    }

    let result: readonly InvestorRecord[] = all;
    if (name === "match_investor") {
      if (!args.stage && !args.sector && !args.region) {
        throw new Error("Provide a stage, sector, or region");
      }
      result = result.filter(
        (x) =>
          (!args.stage || x.stages.some((v) => norm(v) === norm(args.stage))) &&
          (!args.sector || x.sectors.some((v) => matches(v, args.sector))) &&
          (!args.region || x.region === args.region),
      );
    } else {
      result = result.filter(
        (x) =>
          (!args.query || [x.name, x.description, ...x.sectors].some((v) => matches(v, args.query))) &&
          matches(x.hq_city, args.city) &&
          (!args.region || x.region === args.region) &&
          (!args.stage || x.stages.some((v) => norm(v) === norm(args.stage))) &&
          (!args.investor_type || norm(x.investor_type) === norm(args.investor_type)),
      );
    }

    return {
      disclosure: DISCLOSURE,
      kind: "honorees",
      count: result.length,
      investors: result.slice(0, 100),
      note: "A directory match is not a recommendation or a verified capital ranking.",
    };
  }

  function handleMessage(raw: unknown): JsonRpcResponse | null {
    if (!isRecord(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
      const id = isRecord(raw) && raw.id !== undefined ? raw.id : null;
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid request" } };
    }
    if (raw.id === undefined) return null;

    const id = raw.id;
    const params = isRecord(raw.params) ? raw.params : undefined;

    try {
      let result: unknown;
      if (raw.method === "server/discover") {
        // MCP 2026-07-28 discovery handshake.
        result = {
          supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
          capabilities: { tools: {} },
          instructions: DISCLOSURE,
          serverInfo: SERVER_INFO,
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: SERVER_INFO.name,
              title: SERVER_INFO.title,
              version: SERVER_INFO.version,
              description: DISCLOSURE,
            },
          },
        };
      } else if (raw.method === "initialize") {
        // MCP 2025-06-18 (and backward-compatible) handshake.
        result = {
          protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: DISCLOSURE,
        };
      } else if (raw.method === "ping") {
        result = {};
      } else if (raw.method === "tools/list") {
        result = { tools: TOOLS };
      } else if (raw.method === "tools/call") {
        const output = runTool(params?.name, params?.arguments ?? {});
        result = { content: [{ type: "text", text: JSON.stringify(output) }] };
      } else {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
      }
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: `${DISCLOSURE} ${msg}` }] },
      };
    }
  }

  function handlePayload(payload: unknown): JsonRpcResponse | JsonRpcResponse[] | null {
    if (!Array.isArray(payload)) return handleMessage(payload);
    if (payload.length === 0) return handleMessage(null);
    const replies = payload.map(handleMessage).filter((item): item is JsonRpcResponse => item !== null);
    return replies.length > 0 ? replies : null;
  }

  return { runTool, handleMessage, handlePayload };
}
