#!/usr/bin/env node
// Venturus is an AI-powered Hero Agent run by Colorado Startups. Offline, read-only MCP over stdio.
import { readFileSync } from "node:fs";

import {
  createVenturusCore,
  type FanFavoritesSeed,
  type InvestorDirectoryBundle,
} from "./core.ts";

const root = new URL("../", import.meta.url);

let directory: InvestorDirectoryBundle;
let favorites: FanFavoritesSeed;
try {
  directory = JSON.parse(
    readFileSync(new URL("dist/investors.json", root), "utf8"),
  ) as InvestorDirectoryBundle;
  favorites = JSON.parse(
    readFileSync(new URL("data/fan-favorites/2026-seed.json", root), "utf8"),
  ) as FanFavoritesSeed;
  if (directory.kind !== "honorees" || !Array.isArray(directory.investors)) {
    throw new Error("invalid directory");
  }
} catch {
  console.error("Venturus: build the public bundles with node scripts/validate_and_build.ts first.");
  process.exit(1);
}

const core = createVenturusCore(directory, favorites);

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer | string) => {
  const piece = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
  buffer = Buffer.concat([buffer, piece]);
  while (true) {
    const end = buffer.indexOf("\n");
    if (end === -1) break;
    const line = buffer.subarray(0, end).toString("utf8").trim();
    buffer = buffer.subarray(end + 1);
    if (!line) continue;
    try {
      const message: unknown = JSON.parse(line);
      const reply = core.handlePayload(message);
      if (reply !== null) {
        process.stdout.write(`${JSON.stringify(reply)}\n`);
      }
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
    }
  }
});
