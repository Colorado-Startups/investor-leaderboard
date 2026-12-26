#!/usr/bin/env node
// Focused directory and scoring regression tests using Node built-in test runner.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  AGGREGATORS,
  bayesianScore,
  build,
  CRITERIA,
  eligibleFanScore,
  firstPartyHost,
  loadYaml,
  REGION_SLUGS,
  ROOT,
  validateEdition,
  validateInvestor,
  validateTracks,
  type InvestorRecord,
} from "./validate_and_build.ts";
import { writeOrCheckWiki, type ProductLock } from "./generate_wiki.ts";

const sampleRecord = loadYaml(join(ROOT, "data/investors/access-venture-partners.yaml"));
const tracksDoc = JSON.parse(readFileSync(join(ROOT, "rubric/tracks.json"), "utf8")) as Record<string, unknown>;

function clone<T>(value: T): T {
  return structuredClone(value);
}

test("catalog build and schema validation (42+ firms)", () => {
  const count = build(ROOT, { check: true });
  assert.ok(count >= 42, `expected at least 42 investors, got ${count}`);
  assert.equal(validateInvestor(sampleRecord, "access-venture-partners.yaml"), "accessvp.com");

  const badCases: Array<[string, unknown]> = [
    ["investor_type", "unknown"],
    ["stages", ["late"]],
    ["check_size", "unsupported"],
    ["aum_range", "unsupported"],
    ["description", "Bad 3-year claim."],
  ];
  for (const [field, bad] of badCases) {
    const record = clone(sampleRecord);
    record[field] = bad;
    assert.throws(() => validateInvestor(record, "access-venture-partners.yaml"), Error, field);
  }
});

test("locked region slugs", () => {
  const expected = new Set([
    "photon-mountain",
    "space-peak",
    "fusion-canyon",
    "genome-basin",
    "aero-plateau",
    "therma-caldera",
    "helios-mesa",
    "elsewhere",
  ]);
  assert.deepEqual(REGION_SLUGS, expected);
  for (const slug of [...expected].sort()) {
    const record = clone(sampleRecord);
    record.region = slug;
    assert.equal(validateInvestor(record, "access-venture-partners.yaml"), "accessvp.com");
  }
  for (const bad of ["front-range", "", ["photon-mountain"]]) {
    const record = clone(sampleRecord);
    record.region = bad;
    assert.throws(() => validateInvestor(record, "access-venture-partners.yaml"), Error);
  }
});

test("aggregators forbidden and official domain only", () => {
  for (const host of AGGREGATORS) {
    const record = clone(sampleRecord);
    record.sources = [`https://research.${host}/firm`];
    assert.throws(() => validateInvestor(record, "access-venture-partners.yaml"), Error, host);
  }
  const wrongDomain = clone(sampleRecord);
  wrongDomain.sources = ["https://some-other-firm.invalid/"];
  assert.throws(() => validateInvestor(wrongDomain, "access-venture-partners.yaml"), Error);
  assert.throws(() => firstPartyHost("http://www.accessvp.com/"), Error);
});

test("duplicate website host is rejected", () => {
  const normalized = firstPartyHost("https://www.accessvp.com/another-page");
  assert.equal(normalized, firstPartyHost(sampleRecord.website));

  const folder = mkdtempSync(join(tmpdir(), "investor-dup-"));
  try {
    cpSync(join(ROOT, "data"), join(folder, "data"), { recursive: true });
    cpSync(join(ROOT, "rubric"), join(folder, "rubric"), { recursive: true });
    const targetPath = join(folder, "data/investors/ai-capital.yaml");
    const updated = readFileSync(targetPath, "utf8").replaceAll(
      "https://www.ai.vc/",
      "https://accessvp.com/another-page",
    );
    writeFileSync(targetPath, updated, "utf8");
    assert.throws(() => build(folder, { check: true }), /duplicate investor website/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("--check fails when dist bundles are missing or stale", () => {
  const folder = mkdtempSync(join(tmpdir(), "investor-dist-check-"));
  try {
    cpSync(join(ROOT, "data"), join(folder, "data"), { recursive: true });
    cpSync(join(ROOT, "rubric"), join(folder, "rubric"), { recursive: true });
    assert.throws(() => build(folder, { check: true }), /missing dist\/investors\.json/);

    build(folder, { check: false });
    assert.ok(build(folder, { check: true }) >= 42);

    writeFileSync(join(folder, "dist/stats.json"), "{}\n", "utf8");
    assert.throws(() => build(folder, { check: true }), /stale dist\/stats\.json/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("Colorado-only capital metadata", () => {
  validateTracks(tracksDoc);
  const tracks = tracksDoc.tracks as Array<Record<string, unknown>>;
  const capital = tracks[0]!;
  assert.equal(capital.window_years, 1);
  assert.match(String(capital.headquarters_rule), /out-of-state investments are excluded/);
  assert.equal(capital.raw_deal_sheets_purge_days_after_publish, 90);

  const altered = clone(tracksDoc);
  (altered.tracks as Array<Record<string, unknown>>)[0]!.headquarters_rule = "All investments qualify.";
  assert.throws(() => validateTracks(altered), Error);
});

test("seven criteria weights total exactly 1.00", () => {
  const tracks = tracksDoc.tracks as Array<Record<string, unknown>>;
  const fan = tracks[1]!;
  const criteria = fan.criteria as Array<{ weight: number }>;
  assert.equal(criteria.length, 7);
  const sumBp = criteria.reduce((acc, item) => acc + Math.round(item.weight * 100), 0);
  assert.equal(sumBp, 100);

  const altered = clone(tracksDoc);
  ((altered.tracks as Array<Record<string, unknown>>)[1]!.criteria as Array<{ weight: number }>)[0]!.weight = 0.21;
  assert.throws(() => validateTracks(altered), Error);
});

test("Bayesian smoothing, 5-tier rubric, and minimum public quorum (N >= 5)", () => {
  assert.equal(bayesianScore([]), 3);
  assert.equal(bayesianScore(Array.from({ length: 10 }, () => 5)), 4);
  assert.ok(bayesianScore(Array.from({ length: 9 }, () => 5)) < 4);

  const fan = (tracksDoc.tracks as Array<Record<string, unknown>>)[1]!;
  assert.equal(fan.min_verified_ratings, 5);
  assert.equal(fan.min_public, 5);
  assert.equal(fan.half_life_months, 24);
  assert.equal(fan.visibility_default, "top-public");
  assert.deepEqual(fan.verification, ["Verified Colorado Startups account", "Cloudflare Turnstile"]);
  assert.equal((fan.tiers as unknown[]).length, 5);
  assert.throws(() => bayesianScore([6]), Error);

  const legacyTracks = clone(tracksDoc);
  (legacyTracks.tracks as Array<Record<string, unknown>>)[1]!.verification = [
    "Turnstile",
    "One-click email verification",
  ];
  assert.throws(() => validateTracks(legacyTracks), /rating policy changed/);

  const perfect: Record<string, number> = {};
  for (const key of Object.keys(CRITERIA)) {
    perfect[key] = 5;
  }
  assert.equal(eligibleFanScore(Array.from({ length: 4 }, () => perfect), tracksDoc), null);
  const fivePerfect = eligibleFanScore(Array.from({ length: 5 }, () => perfect), tracksDoc);
  assert.ok(fivePerfect !== null && Math.abs(fivePerfect - 55 / 15) < 1e-9);
  assert.equal(eligibleFanScore(Array.from({ length: 10 }, () => perfect), tracksDoc), 4);

  const altered = { ...perfect, founder_friendliness: 1 };
  const score = eligibleFanScore(Array.from({ length: 10 }, () => altered), tracksDoc);
  assert.ok(score !== null && Math.abs(score - 3.6) < 1e-9);
});

test("initial directory cannot publish ranks", () => {
  const investorsDir = join(ROOT, "data/investors");
  const records: Record<string, InvestorRecord> = {};
  for (const file of readdirSync(investorsDir)) {
    if (!file.endsWith(".yaml")) continue;
    const record = loadYaml(join(investorsDir, file)) as unknown as InvestorRecord;
    records[record.id] = record;
  }
  const edition = loadYaml(join(ROOT, "data/editions/2026-directory.yaml"));
  validateEdition(edition, records);
  (edition.entries as Array<Record<string, unknown>>)[0]!.rank = 1;
  assert.throws(() => validateEdition(edition, records), Error);
});

test("optional additive geo fields (address, lat, lon, geo_source) parse and validate", () => {
  const folder = mkdtempSync(join(tmpdir(), "investor-geo-"));
  try {
    const yamlPath = join(folder, "geo.yaml");
    writeFileSync(
      yamlPath,
      [
        'id: example-investor',
        'name: "Example Investor"',
        'website: "https://example.com/"',
        'hq_city: "Westminster"',
        'investor_type: vc',
        'stages:',
        '  - "seed"',
        'sectors:',
        '  - "enterprise"',
        'description: "Early stage Colorado venture firm backing seed software companies."',
        'sources:',
        '  - "https://example.com/"',
        'address: "100 Example Ave, Westminster, CO 80021"',
        'lat: 39.9145',
        'lon: -105.1211',
        'geo_source: "https://example.com/contact/"',
        "",
      ].join("\n"),
      "utf8",
    );
    const loaded = loadYaml(yamlPath);
    assert.equal(loaded.lat, 39.9145);
    assert.equal(loaded.lon, -105.1211);
    assert.equal(validateInvestor(loaded, "example-investor.yaml"), "example.com");

    const badLon = clone(loaded);
    badLon.lon = -190;
    assert.throws(() => validateInvestor(badLon, "example-investor.yaml"), /invalid lon/);

    const badAddr = clone(loaded);
    badAddr.address = "";
    assert.throws(() => validateInvestor(badAddr, "example-investor.yaml"), /invalid address/);

    const unpaired = clone(loaded);
    delete unpaired.lat;
    assert.throws(() => validateInvestor(unpaired, "example-investor.yaml"), /lat and lon must appear together/);

    const publicGeo = clone(loaded);
    publicGeo.geo_source = "https://www.sec.gov/Archives/edgar/data/123456/primary_doc.xml";
    assert.equal(validateInvestor(publicGeo, "example-investor.yaml"), "example.com");

    const offDomain = clone(loaded);
    offDomain.geo_source = "https://some-other-firm.invalid/contact/";
    assert.throws(() => validateInvestor(offDomain, "example-investor.yaml"), /geo_source must be an official firm or public record/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("wiki files are current, complete, and aligned with past-year and account-required policy", () => {
  assert.deepEqual(writeOrCheckWiki(ROOT, true), []);
  const lock = JSON.parse(readFileSync(join(ROOT, "product.lock"), "utf8")) as ProductLock;
  const shortCommit = lock.commit.slice(0, 7);
  const disclosure =
    "Venturus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Investment Firms Leaderboard data (firms, VCs, micro-VCs, angel groups, and family offices). For individual angels writing personal checks, see https://coloradostartups.org/angel-investors/. Canonical consolidated MCP: https://coloradostartups.org/mcp/leaderbeard.";

  for (const name of ["Home.md", "_Sidebar.md", "Dual-Pillar-Scoring.md", "Venturus-MCP.md"]) {
    const filePath = join(ROOT, "docs", "wiki", name);
    assert.doesNotThrow(() => readFileSync(filePath, "utf8"), `missing wiki file: ${name}`);
    const content = readFileSync(filePath, "utf8");
    if (name !== "_Sidebar.md") {
      assert.ok(content.includes(disclosure), name);
    }
    assert.ok(!/3-year|3-yr/i.test(content), `stale 3-year wording in ${name}`);
    assert.ok(!/[\u2013\u2014]/.test(content), `em or en dash in ${name}`);
  }

  const home = readFileSync(join(ROOT, "docs", "wiki", "Home.md"), "utf8");
  assert.ok(home.includes("108"));
  assert.ok(home.includes(shortCommit));
  assert.ok(home.includes("/api/ratings/mine"));

  const scoring = readFileSync(join(ROOT, "docs", "wiki", "Dual-Pillar-Scoring.md"), "utf8");
  assert.ok(scoring.includes("World Impact, Goodwill & Ecosystem Benefit"));
  assert.ok(scoring.includes("/api/ratings/mine"));
});

test("wiki generator is deterministic and detects missing or stale files", () => {
  const folder = mkdtempSync(join(tmpdir(), "investor-wiki-"));
  try {
    cpSync(join(ROOT, "dist"), join(folder, "dist"), { recursive: true });
    cpSync(join(ROOT, "data", "fan-favorites"), join(folder, "data", "fan-favorites"), { recursive: true });
    cpSync(join(ROOT, "product.lock"), join(folder, "product.lock"));

    const missing = writeOrCheckWiki(folder, true);
    assert.equal(missing.length, 2);
    assert.ok(missing[0]?.includes("docs/wiki/Home.md: missing"));
    assert.ok(missing[1]?.includes("docs/wiki/_Sidebar.md: missing"));

    assert.deepEqual(writeOrCheckWiki(folder, false), []);
    const firstHome = readFileSync(join(folder, "docs", "wiki", "Home.md"), "utf8");
    const firstSidebar = readFileSync(join(folder, "docs", "wiki", "_Sidebar.md"), "utf8");

    assert.deepEqual(writeOrCheckWiki(folder, false), []);
    assert.equal(readFileSync(join(folder, "docs", "wiki", "Home.md"), "utf8"), firstHome);
    assert.equal(readFileSync(join(folder, "docs", "wiki", "_Sidebar.md"), "utf8"), firstSidebar);
    assert.deepEqual(writeOrCheckWiki(folder, true), []);

    writeFileSync(join(folder, "docs", "wiki", "Home.md"), `${firstHome}drift\n`, "utf8");
    const staleHome = writeOrCheckWiki(folder, true);
    assert.equal(staleHome.length, 1);
    assert.ok(staleHome[0]?.includes("docs/wiki/Home.md: stale"));

    writeFileSync(join(folder, "docs", "wiki", "Home.md"), firstHome, "utf8");
    writeFileSync(join(folder, "docs", "wiki", "_Sidebar.md"), `${firstSidebar}drift\n`, "utf8");
    const staleSidebar = writeOrCheckWiki(folder, true);
    assert.equal(staleSidebar.length, 1);
    assert.ok(staleSidebar[0]?.includes("docs/wiki/_Sidebar.md: stale"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
