import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const REGION_SLUGS = [
  "photon-mountain",
  "fluxon-ridge",
  "plasma-prairie",
  "neuron-basin",
  "graviton-upland",
  "therma-mesa",
  "zeolite-plateau",
  "elsewhere",
] as const;

interface JsonRpcReply {
  jsonrpc: string;
  id: number | null;
  result?: {
    isError?: boolean;
    protocolVersion?: string;
    supportedVersions?: string[];
    instructions?: string;
    serverInfo?: { id?: string; name: string; title?: string; version: string; description: string };
    tools?: Array<{
      name: string;
      inputSchema: { properties: { region?: { enum: string[] } } };
    }>;
    content?: Array<{ type: string; text: string }>;
  };
  error?: { code: number; message: string };
}

interface Waiter {
  resolve: (msg: JsonRpcReply | JsonRpcReply[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function startServer(serverPath = "mcp/stdio-server.ts") {
  const child = spawn(process.execPath, [serverPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = new Map<number, Waiter>();
  let buffer = "";
  let stderr = "";
  let exitError: Error | null = null;
  let id = 0;

  const failPending = (reason: string) => {
    if (!exitError) exitError = new Error(reason);
    for (const [key, waiter] of replies) {
      clearTimeout(waiter.timer);
      replies.delete(key);
      waiter.reject(exitError);
    }
  };

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const pos = buffer.indexOf("\n");
      const line = buffer.slice(0, pos);
      buffer = buffer.slice(pos + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line) as JsonRpcReply | JsonRpcReply[];
      const key = Array.isArray(msg) ? msg[0]?.id : msg.id;
      if (typeof key === "number") {
        const waiter = replies.get(key);
        if (waiter) {
          clearTimeout(waiter.timer);
          replies.delete(key);
          waiter.resolve(msg);
        }
      }
    }
  });

  child.on("error", (err: Error) => {
    failPending(`stdio server failed to spawn: ${err.message}`);
  });

  child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
    const detail = stderr.trim();
    failPending(
      `stdio server exited early (code=${code ?? "null"}, signal=${signal ?? "none"})${detail ? `: ${detail}` : ""}`,
    );
  });

  function request(method: string, params: Record<string, unknown> = {}): Promise<JsonRpcReply> {
    if (exitError) return Promise.reject(exitError);
    return new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => {
        replies.delete(key);
        reject(new Error(`Server timed out waiting for ${method}`));
      }, 3000);
      replies.set(key, {
        resolve: (msg) => resolve(msg as JsonRpcReply),
        reject,
        timer,
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: key, method, params })}\n`);
    });
  }

  function sendBatch(messages: Array<Record<string, unknown>>): Promise<JsonRpcReply[]> {
    if (exitError) return Promise.reject(exitError);
    const firstId = ++id;
    const secondId = ++id;
    const payload = messages.map((m) =>
      m.method === "notifications/initialized"
        ? m
        : { ...m, id: m.id === "first" ? firstId : secondId },
    );
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        replies.delete(firstId);
        reject(new Error("Batch timed out"));
      }, 3000);
      replies.set(firstId, {
        resolve: (msg) => resolve(msg as JsonRpcReply[]),
        reject,
        timer,
      });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async function call(name: string, args: Record<string, unknown> = {}) {
    const msg = await request("tools/call", { name, arguments: args });
    assert.equal(msg.result?.isError, undefined);
    const text = msg.result?.content?.[0]?.text;
    assert.ok(text);
    return JSON.parse(text) as Record<string, unknown>;
  }

  function close() {
    child.stdin.end();
    child.kill();
  }

  return { request, sendBatch, call, close };
}

test("Venturus offline MCP is read-only and discloses its operator", async (t) => {
  const server = startServer();
  try {
    const disc = await server.request("server/discover");
    assert.ok(disc.result?.supportedVersions?.includes("2026-07-28"));
    assert.ok(disc.result?.supportedVersions?.includes("2025-06-18"));
    assert.equal(disc.result?.serverInfo?.id, "io.github.Colorado-Startups/venturus");
    assert.match(disc.result?.instructions ?? "", /Venturus is a Hero Agent run by Colorado Startups\. It is read-only, powered by AI/);

    const init = await server.request("initialize");
    assert.equal(init.result?.serverInfo?.id, "io.github.Colorado-Startups/venturus");
    assert.equal(init.result?.serverInfo?.name, "venturus");
    assert.equal(init.result?.protocolVersion, "2025-06-18");

    for (const version of ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]) {
      const negotiated = await server.request("initialize", { protocolVersion: version });
      assert.equal(negotiated.result?.protocolVersion, version);
    }

    const unknown = await server.request("initialize", { protocolVersion: "2099-01-01" });
    assert.equal(unknown.result?.protocolVersion, "2025-06-18");
    assert.match(init.result?.serverInfo?.description ?? "", /Hero Agent run by Colorado Startups\. It is read-only, powered by AI/);

    const list = await server.request("tools/list");
    const listedTools = list.result?.tools ?? [];
    assert.deepEqual(
      listedTools.map((x) => x.name),
      ["search_investors", "match_investor", "top_deployers", "investor_fan_favorites", "investor_profile"],
    );

    for (const tool of listedTools.filter((x) => ["search_investors", "match_investor"].includes(x.name))) {
      assert.deepEqual(tool.inputSchema.properties.region?.enum, [...REGION_SLUGS]);
    }

    for (const region of REGION_SLUGS) {
      assert.equal((await server.call("search_investors", { region })).kind, "honorees");
      assert.equal((await server.call("match_investor", { region })).kind, "honorees");
    }

    const badRegion = await server.request("tools/call", {
      name: "search_investors",
      arguments: { region: "front-range" },
    });
    assert.equal(badRegion.result?.isError, true);

    const search = await server.call("search_investors", { query: "Access Venture Partners" });
    assert.equal(search.kind, "honorees");
    assert.equal(search.count, 1);
    assert.match(String(search.disclosure), /Hero Agent run by Colorado Startups\. It is read-only, powered by AI/);

    const profile = await server.call("investor_profile", { id: "access-venture-partners" });
    assert.equal((profile.investor as { id: string }).id, "access-venture-partners");

    assert.ok(Number((await server.call("match_investor", { stage: "seed" })).count) > 0);

    const vc = await server.call("search_investors", { investor_type: "vc" });
    const vcInvestors = vc.investors as Array<{ investor_type: string }>;
    assert.ok(Number(vc.count) > 0);
    assert.ok(vcInvestors.every((x) => x.investor_type === "vc"));
    assert.ok(Number((await server.call("search_investors", { investor_type: "micro-vc" })).count) > 0);
    assert.ok(Number((await server.call("search_investors", { investor_type: "corporate-vc" })).count) > 0);
    assert.ok(!vcInvestors.some((x) => ["micro-vc", "corporate-vc"].includes(x.investor_type)));

    assert.deepEqual((await server.call("top_deployers")).entries, []);
    assert.deepEqual((await server.call("investor_fan_favorites")).entries, []);

    const missingId = await server.request("tools/call", { name: "investor_profile", arguments: {} });
    assert.equal(missingId.result?.isError, true);

    const unknownMethod = await server.request("unknown/method");
    assert.equal(unknownMethod.error?.code, -32601);

    await t.test("JSON-RPC batches return responses and skip notifications", async () => {
      const responses = await server.sendBatch([
        { jsonrpc: "2.0", id: "first", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "second", method: "tools/list" },
      ]);
      assert.ok(Array.isArray(responses));
      assert.equal(responses.length, 2);
      assert.deepEqual(responses[0]?.result, {});
      assert.ok((responses[1]?.result?.tools?.length ?? 0) > 0);
    });
  } finally {
    server.close();
  }
});

test("stdio harness fails fast on non-zero child exit instead of timing out", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "venturus-fail-fast-"));
  const missingServer = join(tempDir, "nonexistent-server.ts");
  const startedAt = Date.now();
  const server = startServer(missingServer);
  try {
    await assert.rejects(
      () => server.request("initialize"),
      /stdio server exited early \(code=1/,
    );
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 1500, `expected fail-fast under 1500ms, took ${elapsedMs}ms`);
  } finally {
    server.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
