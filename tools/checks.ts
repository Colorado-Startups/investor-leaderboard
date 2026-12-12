#!/usr/bin/env node
// The repository's text checks, defined once. CI calls this file; anyone may run it before a commit.
//
//   node tools/checks.ts              check the tracked and new files of this repository
//   node tools/checks.ts --self-test  seeded trees that must pass and must fail
//
// Checks:
//   json     every *.json parses
//   dash     no em dash and no en dash in any text file (house rule: a spaced en dash reads as an em dash)
//   email    no email address in a text file, except reserved example domains (contact data never enters git)
//   private  no file at a path this repository never holds, and no JSON key that starts with cs_ or is evidence: those
//            stay in private repositories
// Exit 0: clean. Exit 1: a finding. Exit 2: could not check (infrastructure, not a finding).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DASHES = ["\u2014", "\u2013"] as const;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const EXAMPLE_DOMAINS = /(^|\.)(example\.(com|org|net)|[a-z0-9-]+\.invalid)$/;

const PRIVATE_NAMES = new Set([
  "accounts.registry.json",
  "llc-restart.json",
  "keys.toml",
  "signins.toml",
  "recommendations.md",
  "no-promote.json",
]);

const PRIVATE_DIRS = new Set(["local", "credit-applications", "applications", "partners"]);

class CannotCheck extends Error {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function files(root: string): string[] {
  // In a git repository: tracked files plus untracked ones that are not ignored.
  // Elsewhere (the self-test's seeded trees): every file.
  if (existsSync(join(root, ".git"))) {
    try {
      const stdout = execFileSync(
        "git",
        ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        { encoding: "utf8" },
      );
      return stdout.split("\0").filter(Boolean);
    } catch {
      throw new CannotCheck("git ls-files failed");
    }
  }

  const found: string[] = [];
  function walk(dir: string): void {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else {
        found.push(relative(root, full).replace(/\\/g, "/"));
      }
    }
  }
  walk(root);
  return found;
}

function privateKeys(node: unknown, where: string): string[] {
  const out: string[] = [];
  if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("cs_") || k === "evidence") {
        out.push(`${where}.${k}`);
      }
      out.push(...privateKeys(v, `${where}.${k}`));
    }
  } else if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      out.push(...privateKeys(node[i], `${where}[${i}]`));
    }
  }
  return out;
}

export function check(root: string): string[] {
  const out: string[] = [];
  for (const rel of files(root)) {
    const parts = rel.split("/");
    const base = parts[parts.length - 1] ?? "";
    const parentDirs = parts.slice(0, -1);
    if (PRIVATE_NAMES.has(base) || parentDirs.some((dir) => PRIVATE_DIRS.has(dir))) {
      out.push(`private: ${rel} is a path that stays in the private repository`);
    }
    const filePath = join(root, rel);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      continue;
    }
    const raw = readFileSync(filePath);
    if (raw.subarray(0, 8000).includes(0)) {
      continue; // binary
    }
    const text = raw.toString("utf8");
    if (rel.endsWith(".json")) {
      try {
        const doc: unknown = JSON.parse(text);
        for (const k of privateKeys(doc, "$")) {
          out.push(`private: ${rel} has the key ${k}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        out.push(`json: ${rel} does not parse (${msg})`);
      }
    }
    const lines = text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx] ?? "";
      const lineNum = idx + 1;
      if (DASHES.some((d) => line.includes(d))) {
        out.push(`dash: ${rel}:${lineNum} has an em or en dash; use a comma, semicolon, period or parentheses`);
      }
      for (const match of line.matchAll(EMAIL)) {
        const domain = (match[1] ?? "").toLowerCase();
        if (!EXAMPLE_DOMAINS.test(domain)) {
          out.push(`email: ${rel}:${lineNum} has an email address; contact data stays out of git`);
        }
      }
    }
  }
  return out;
}

export function selfTest(): number {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, string>>, string | null]> = [
    ["a clean tree passes", { "README.md": "Plain text.\n", "a.json": '{"x": 1}\n' }, null],
    ["an em dash is found", { "README.md": "one \u2014 two\n" }, "dash"],
    ["an en dash is found", { "README.md": "one \u2013 two\n" }, "dash"],
    ["an email address is found", { "README.md": `write to someone${"@"}company.co\n` }, "email"],
    ["an example.com address is allowed", { "README.md": "a@example.com and b@test.invalid\n" }, null],
    ["JSON that does not parse is found", { "a.json": "{nope\n" }, "json"],
    ["a cs_ key is found", { "a.json": '{"rows": [{"id": "x", "cs_status": "open"}]}\n' }, "private"],
    ["an evidence key is found, nested", { "a.json": '{"rows": [{"t": {"evidence": []}}]}\n' }, "private"],
    ["a key that only contains cs_ passes", { "a.json": '{"docs_url": "x"}\n' }, null],
    ["a private file name is found", { "catalog/keys.toml": "x\n" }, "private"],
    ["a private folder is found", { "applications/aws.md": "draft\n" }, "private"],
    ["a local/ folder is found", { "local/notes.md": "x\n" }, "private"],
    ["a binary file is skipped", { "logo.png": "\0\u2014" }, null],
  ];

  let bad = 0;
  for (const [name, tree, want] of cases) {
    const dir = mkdtempSync(join(tmpdir(), "checks-self-test-"));
    let found: string[];
    try {
      for (const [rel, text] of Object.entries(tree)) {
        const target = join(dir, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text, "utf8");
      }
      found = check(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const ok = want === null ? found.length === 0 : found.length > 0 && found.every((f) => f.startsWith(`${want}:`));
    if (!ok) bad += 1;
    console.log(`self-test: ${ok ? "ok   " : "WRONG"} ${name}${ok ? "" : ` (found ${JSON.stringify(found)})`}`);
  }
  console.log(`self-test: ${cases.length - bad} of ${cases.length} cases behave`);
  return bad > 0 ? 1 : 0;
}

function main(argv: string[]): number {
  try {
    if (argv.length === 1 && argv[0] === "--self-test") {
      return selfTest();
    }
    if (argv.length > 0) {
      console.log("usage: node tools/checks.ts [--self-test]");
      return 2;
    }
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const out = check(root);
    for (const line of out) {
      console.log(`checks: ${line}`);
    }
    console.log(out.length === 0 ? "checks: clean" : `checks: ${out.length} finding(s)`);
    return out.length > 0 ? 1 : 0;
  } catch (err) {
    if (err instanceof CannotCheck) {
      console.log(`checks: could not check: ${err.message} (infrastructure, not a finding)`);
      return 2;
    }
    throw err;
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exit(main(process.argv.slice(2)));
}
