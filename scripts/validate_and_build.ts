#!/usr/bin/env node
// Validate the public investor directory and build or verify deterministic, unranked JSON bundles.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const KINDS = new Set([
  "vc",
  "angel-group",
  "growth-equity",
  "accelerator",
  "micro-vc",
  "corporate-vc",
  "impact-fund",
  "family-office",
]);

export const STAGES = new Set(["pre-seed", "seed", "series-a", "series-b", "growth-late"]);

export const CHECK_SIZES = new Set([
  "under-500k",
  "500k-1m",
  "1m-3m",
  "3m-15m",
  "15m-50m",
  "over-50m",
]);

export const AUM_RANGES = new Set([
  "under-50m",
  "50m-100m",
  "100m-250m",
  "250m-500m",
  "500m-1b",
  "over-1b",
]);

export const REGION_SLUGS = new Set([
  "photon-mountain",
  "fluxon-ridge",
  "plasma-prairie",
  "neuron-basin",
  "graviton-upland",
  "therma-mesa",
  "zeolite-plateau",
  "elsewhere",
]);

export const AGGREGATORS = new Set([
  "crunchbase.com",
  "pitchbook.com",
  "cbinsights.com",
  "tracxn.com",
  "zoominfo.com",
  "owler.com",
  "apollo.io",
  "rocketreach.co",
  "linkedin.com",
  "wikipedia.org",
]);

export const CRITERIA: Readonly<Record<string, number>> = {
  founder_friendliness: 20,
  process_speed: 15,
  post_invest_support: 15,
  colorado_commitment: 15,
  domain_insight: 15,
  follow_on_network: 10,
  communication_trust: 10,
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DIGITS_OR_DASHES = /[0-9\u2013\u2014-]/;
const REQUIRED_INVESTOR_KEYS = new Set([
  "id",
  "name",
  "website",
  "hq_city",
  "investor_type",
  "stages",
  "sectors",
  "description",
  "sources",
]);
const OPTIONAL_INVESTOR_KEYS = new Set([
  "founded_year",
  "check_size",
  "aum_range",
  "colorado_portfolio",
  "region",
  "address",
  "lat",
  "lon",
  "geo_source",
]);
const EDITION_KEYS = new Set(["id", "title", "kind", "published", "summary", "method", "entries"]);

export type YamlScalar = string | number;
export type YamlValue = YamlScalar | YamlValue[] | { [key: string]: YamlValue };

export interface InvestorRecord {
  id: string;
  name: string;
  website: string;
  hq_city: string;
  investor_type: string;
  stages: string[];
  sectors: string[];
  description: string;
  sources: string[];
  founded_year?: number;
  check_size?: string;
  aum_range?: string;
  colorado_portfolio?: string[];
  region?: string;
  address?: string;
  lat?: number;
  lon?: number;
  geo_source?: string;
}

export interface TrackCriterion {
  id: string;
  title?: string;
  weight: number;
}

export interface TrackTier {
  id: string;
  label: string;
  min: number;
  max: number;
  tone: string;
  public_default: boolean;
}

export interface TracksDoc {
  keeper?: {
    id: string;
    name: string;
    disclosure: string;
  };
  tracks: [
    {
      id: string;
      window_years: number;
      metric: string;
      currency: string;
      headquarters_rule: string;
      collection_month: string;
      collection: string;
      verification: string;
      announcement: string;
      raw_deal_sheets_purge_days_after_publish: number;
    },
    {
      id: string;
      rating_scale: { min: number; max: number };
      min_verified_ratings: number;
      min_public: number;
      half_life_months: number;
      visibility_default: string;
      bayesian: { m: number; prior_mean: number };
      verification: string[];
      criteria: TrackCriterion[];
      tiers: TrackTier[];
    },
  ];
}

export interface EditionEntry {
  investor: string;
  name: string;
}

export interface EditionDoc {
  id: string;
  title: string;
  kind: string;
  published: string;
  summary: string;
  method: string;
  entries: EditionEntry[];
}

export function need(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function scalar(text: string): YamlScalar {
  if (text.startsWith('"')) {
    const value: unknown = JSON.parse(text);
    need(typeof value === "string", "expected quoted string");
    return value;
  }
  if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(text)) {
    return Number.parseFloat(text);
  }
  need(SLUG.test(text), `unsupported YAML scalar: ${text}`);
  return text;
}

export function loadYaml(path: string): Record<string, unknown> {
  // Parse only this catalog's plain YAML subset; fail closed on unsupported syntax.
  const raw = readFileSync(path, "utf8").split(/\r?\n/);
  const lines: Array<[number, string]> = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const line = raw[idx] ?? "";
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    need(
      !line.includes("\t") && indent % 2 === 0 && line === line.trimEnd(),
      `${path}:${idx + 1}: unsupported whitespace`,
    );
    lines.push([indent, line.trim()]);
  }

  function pair(text: string): [string, string] {
    const sep = text.indexOf(":");
    need(sep !== -1, `${path}: invalid YAML mapping`);
    const key = text.slice(0, sep);
    const rest = text.slice(sep + 1);
    need(SLUG.test(key.replaceAll("_", "-")), `${path}: invalid YAML mapping`);
    need(rest === "" || rest.startsWith(" "), `${path}: mapping needs a space`);
    return [key, rest.trim()];
  }

  function block(startIndex: number, level: number): [YamlValue, number] {
    let i = startIndex;
    const first = lines[i];
    need(first !== undefined && first[0] === level, `${path}: invalid indentation`);
    const sequence = first[1].startsWith("- ");
    const listResult: YamlValue[] = [];
    const mapResult: Record<string, YamlValue> = {};

    while (i < lines.length && lines[i]![0] === level) {
      const text = lines[i]![1];
      if (sequence) {
        need(text.startsWith("- "), `${path}: mixed YAML sequence`);
        const item = text.slice(2);
        if (item.startsWith('"')) {
          listResult.push(scalar(item));
          i += 1;
        } else {
          const [key, value] = pair(item);
          need(Boolean(value), `${path}: empty sequence mapping`);
          const row: Record<string, YamlValue> = { [key]: scalar(value) };
          i += 1;
          if (i < lines.length && lines[i]![0] > level) {
            const [more, nextI] = block(i, level + 2);
            i = nextI;
            need(isPlainObject(more) && !(key in more), `${path}: duplicate field`);
            Object.assign(row, more);
          }
          listResult.push(row);
        }
      } else {
        need(!text.startsWith("- "), `${path}: mixed YAML mapping`);
        const [key, value] = pair(text);
        need(!(key in mapResult), `${path}: duplicate field ${key}`);
        i += 1;
        if (value) {
          mapResult[key] = scalar(value);
          need(i >= lines.length || lines[i]![0] <= level, `${path}: unexpected nesting`);
        } else {
          need(i < lines.length, `${path}: empty field ${key}`);
          const [nested, nextI] = block(i, level + 2);
          mapResult[key] = nested;
          i = nextI;
        }
      }
    }
    need(i === lines.length || lines[i]![0] < level, `${path}: invalid indentation`);
    return [sequence ? listResult : mapResult, i];
  }

  need(lines.length > 0, `${path}: empty document`);
  const [parsed, end] = block(0, 0);
  need(end === lines.length, `${path}: trailing YAML content`);
  need(isPlainObject(parsed), `${path}: top-level YAML must be a mapping`);
  return parsed;
}

export const APPROVED_PUBLIC_GEO_HOSTS: ReadonlySet<string> = new Set([
  "sec.gov",
  "adviserinfo.sec.gov",
  "boulderdowntown.com",
  "boulderreportinglab.org",
  "denverchamber.org",
  "downtowndurango.org",
  "meritage.vc",
  "telluridefoundation.org",
]);

function isApprovedGeoHost(geoHost: string, websiteHost: string): boolean {
  if (geoHost === websiteHost) return true;
  for (const approved of APPROVED_PUBLIC_GEO_HOSTS) {
    if (geoHost === approved || geoHost.endsWith(`.${approved}`)) return true;
  }
  return false;
}

export function firstPartyHost(url: unknown): string {
  need(typeof url === "string", "source URL must be a string");
  need(!/\s/.test(url) && url.startsWith("https://"), "source must use a plain HTTPS URL");
  const authority = url.slice(8).split(/[/?#]/, 1)[0] ?? "";
  need(
    Boolean(authority) && !authority.includes("@") && !authority.includes(":"),
    "source must use a plain HTTPS URL",
  );
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("source must use a plain HTTPS URL");
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  need(
    parsed.protocol === "https:" &&
      Boolean(host) &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.port === "" &&
      parsed.hash === "",
    "source must use a plain HTTPS URL",
  );
  for (const blocked of AGGREGATORS) {
    need(host !== blocked && !host.endsWith(`.${blocked}`), `aggregator source forbidden: ${host}`);
  }
  return host;
}

function assertString(value: unknown, field: string, limit = 220): asserts value is string {
  need(
    typeof value === "string" && value.length > 0 && value.length <= limit && value === value.trim(),
    `invalid ${field}`,
  );
}

function assertStringList(value: unknown, field: string): asserts value is string[] {
  need(Array.isArray(value) && value.length > 0, `${field} must be a nonempty list`);
  for (const item of value) {
    assertString(item, field);
  }
  need(new Set(value).size === value.length, `${field} has duplicates`);
}

export function validateInvestor(record: unknown, filename: string): string {
  need(isPlainObject(record), "investor must be a mapping");
  const keys = Object.keys(record);
  for (const req of REQUIRED_INVESTOR_KEYS) {
    need(Object.hasOwn(record, req), `${filename}: missing or unknown investor fields`);
  }
  for (const key of keys) {
    need(
      REQUIRED_INVESTOR_KEYS.has(key) || OPTIONAL_INVESTOR_KEYS.has(key),
      `${filename}: missing or unknown investor fields`,
    );
  }
  need(
    typeof record.id === "string" && SLUG.test(record.id) && filename === `${record.id}.yaml`,
    `${filename}: id mismatch`,
  );
  assertString(record.name, "name", 120);
  assertString(record.hq_city, "hq_city", 60);
  assertString(record.description, "description", 220);
  need(typeof record.investor_type === "string" && KINDS.has(record.investor_type), "invalid investor type");
  assertStringList(record.stages, "stages");
  for (const stage of record.stages) {
    need(STAGES.has(stage), "invalid stage");
  }
  assertStringList(record.sectors, "sectors");
  need(
    record.sectors.every((sector) => sector.length <= 60),
    "sector too long",
  );
  if ("colorado_portfolio" in record) {
    assertStringList(record.colorado_portfolio, "colorado_portfolio");
  }
  if ("region" in record) {
    need(typeof record.region === "string" && REGION_SLUGS.has(record.region), "invalid region");
  }
  if ("address" in record) {
    assertString(record.address, "address", 200);
  }
  need(("lat" in record) === ("lon" in record), `${filename}: lat and lon must appear together`);
  if ("lat" in record && "lon" in record) {
    need(
      typeof record.lat === "number" && Number.isFinite(record.lat) && record.lat >= -90 && record.lat <= 90,
      `${filename}: invalid lat`,
    );
    need(
      typeof record.lon === "number" && Number.isFinite(record.lon) && record.lon >= -180 && record.lon <= 180,
      `${filename}: invalid lon`,
    );
  }
  if ("founded_year" in record) {
    const year = record.founded_year;
    need(
      typeof year === "number" && Number.isInteger(year) && year >= 1950 && year <= 2100,
      "invalid founding year",
    );
  }
  if ("check_size" in record) {
    need(typeof record.check_size === "string" && CHECK_SIZES.has(record.check_size), "invalid check_size");
  }
  if ("aum_range" in record) {
    need(typeof record.aum_range === "string" && AUM_RANGES.has(record.aum_range), "invalid aum_range");
  }

  const description = record.description;
  const periodCount = description.split(".").length - 1;
  need(
    description.endsWith(".") && !DIGITS_OR_DASHES.test(description) && periodCount === 1,
    "description must be one sentence without digits or dashes",
  );

  const host = firstPartyHost(record.website);
  assertStringList(record.sources, "sources");
  need(
    record.sources.every((source) => firstPartyHost(source) === host),
    "sources must be official firm domains",
  );
  if ("geo_source" in record) {
    const geoHost = firstPartyHost(record.geo_source);
    need(isApprovedGeoHost(geoHost, host), `${filename}: geo_source must be an official firm or public record domain`);
  }
  return host;
}

function toBasisPoints(value: unknown): number {
  need(typeof value === "number" && Number.isFinite(value), "criteria weight must be numeric");
  const bp = Math.round(value * 100);
  need(Math.abs(value * 100 - bp) < 1e-9, "criteria weight precision invalid");
  return bp;
}

export function validateTracks(tracks: unknown): TracksDoc {
  need(isPlainObject(tracks) && Array.isArray(tracks.tracks) && tracks.tracks.length === 2, "two tracks required");
  const capital = tracks.tracks[0];
  const fans = tracks.tracks[1];
  need(isPlainObject(capital) && isPlainObject(fans), "invalid track object");

  need(
    capital.id === "colorado-capital-deployed" &&
      capital.window_years === 1 &&
      capital.metric === "verified_usd_deployed_into_colorado_headquartered_companies" &&
      capital.currency === "USD" &&
      typeof capital.headquarters_rule === "string" &&
      capital.headquarters_rule.includes("out-of-state investments are excluded") &&
      capital.collection_month === "March" &&
      capital.collection === "Private D1 form" &&
      typeof capital.verification === "string" &&
      capital.verification.includes("Paul") &&
      capital.announcement === "Early April" &&
      capital.raw_deal_sheets_purge_days_after_publish === 90,
    "Colorado-only capital policy changed",
  );

  const EXPECTED_TIERS = [
    ["peak-backer", "Backer Titan", 4.3, 5.0, "positive", true],
    ["basecamp-ally", "Ally Dwarf", 3.6, 4.29, "positive", true],
    ["trail-partner", "Partner Gnome", 2.8, 3.59, "neutral", true],
    ["rocky-path", "Slow-Walk Gremlin", 2.0, 2.79, "caution", false],
    ["greedy-goblin", "Greedy Goblin", 1.0, 1.99, "caution", false],
  ] as const;

  need(
    fans.id === "fan-favorites" &&
      isPlainObject(fans.rating_scale) &&
      Object.keys(fans.rating_scale).length === 2 &&
      fans.rating_scale.min === 1 &&
      fans.rating_scale.max === 5 &&
      fans.min_verified_ratings === 5 &&
      fans.min_public === 5 &&
      fans.half_life_months === 24 &&
      fans.visibility_default === "top-public" &&
      isPlainObject(fans.bayesian) &&
      Object.keys(fans.bayesian).length === 2 &&
      fans.bayesian.m === 10 &&
      fans.bayesian.prior_mean === 3 &&
      Array.isArray(fans.verification) &&
      fans.verification.length === 2 &&
      fans.verification[0] === "Verified Colorado Startups account" &&
      fans.verification[1] === "Cloudflare Turnstile",
    "rating policy changed",
  );

  const tiers = fans.tiers;
  need(Array.isArray(tiers) && tiers.length === EXPECTED_TIERS.length, "five rating tiers required");
  for (let i = 0; i < EXPECTED_TIERS.length; i += 1) {
    const tier = tiers[i];
    const [id, label, min, max, tone, publicDefault] = EXPECTED_TIERS[i]!;
    need(
      isPlainObject(tier) &&
        tier.id === id &&
        tier.label === label &&
        tier.min === min &&
        tier.max === max &&
        tier.tone === tone &&
        tier.public_default === publicDefault,
      "rating tier policy changed",
    );
  }

  const criteria = fans.criteria;
  need(Array.isArray(criteria) && criteria.length === Object.keys(CRITERIA).length, "seven criteria required");
  const seenIds = new Set<string>();
  let totalBp = 0;
  for (const item of criteria) {
    need(isPlainObject(item) && typeof item.id === "string" && Object.hasOwn(CRITERIA, item.id), "seven criteria required");
    seenIds.add(item.id);
    const bp = toBasisPoints(item.weight);
    need(bp === CRITERIA[item.id], "criteria weights must total exactly 1.00");
    totalBp += bp;
  }
  need(seenIds.size === Object.keys(CRITERIA).length && totalBp === 100, "criteria weights must total exactly 1.00");
  return tracks as unknown as TracksDoc;
}

export function bayesianScore(ratings: readonly number[], m = 10, prior = 3): number {
  // Neutral-prior smoothing of verified, weighted individual ratings.
  need(Number.isInteger(m) && m > 0 && prior >= 1 && prior <= 5, "invalid Bayesian parameters");
  for (const rating of ratings) {
    need(typeof rating === "number" && Number.isFinite(rating) && rating >= 1 && rating <= 5, "rating out of range");
  }
  const sum = ratings.reduce((acc, value) => acc + value, 0);
  return (sum + m * prior) / (ratings.length + m);
}

export function eligibleFanScore(
  verifiedRatings: readonly Record<string, unknown>[],
  tracks: unknown,
): number | null {
  // Return a public score only after the verified minimum is reached.
  const fans = validateTracks(tracks).tracks[1];
  if (verifiedRatings.length < fans.min_verified_ratings) {
    return null;
  }
  const criterionIds = Object.keys(CRITERIA);
  const scores: number[] = [];
  for (const rating of verifiedRatings) {
    need(isPlainObject(rating), "seven ratings required");
    const keys = Object.keys(rating);
    need(
      keys.length === criterionIds.length && criterionIds.every((id) => Object.hasOwn(rating, id)),
      "seven ratings required",
    );
    let weightedBp = 0;
    for (const criterion of fans.criteria) {
      const value = rating[criterion.id];
      need(
        typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 5,
        "rating out of range",
      );
      weightedBp += value * toBasisPoints(criterion.weight);
    }
    scores.push(weightedBp / 100);
  }
  return bayesianScore(scores, fans.bayesian.m, fans.bayesian.prior_mean);
}

function compareInvestors(a: InvestorRecord, b: InvestorRecord): number {
  const nameA = a.name.toLowerCase();
  const nameB = b.name.toLowerCase();
  if (nameA < nameB) return -1;
  if (nameA > nameB) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function isValidIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(text);
}

export function validateEdition(edition: unknown, records: Readonly<Record<string, InvestorRecord>>): void {
  need(isPlainObject(edition), "invalid edition");
  const keys = Object.keys(edition);
  need(
    keys.length === EDITION_KEYS.size && keys.every((key) => EDITION_KEYS.has(key)),
    "edition fields changed",
  );
  need(edition.id === "2026-directory" && edition.kind === "honorees", "initial directory must be unranked");
  need(
    typeof edition.published === "string" && edition.published === "2026-12-09" && isValidIsoDate(edition.published),
    "invalid publication date",
  );
  assertString(edition.title, "title", 120);
  assertString(edition.summary, "summary", 400);
  assertString(edition.method, "method", 1200);

  const expected = Object.values(records).sort(compareInvestors);
  need(Array.isArray(edition.entries) && edition.entries.length === expected.length, "directory must list every firm once, alphabetically, without ranks");
  for (let i = 0; i < expected.length; i += 1) {
    const entry = edition.entries[i];
    const target = expected[i]!;
    need(
      isPlainObject(entry) &&
        Object.keys(entry).length === 2 &&
        entry.investor === target.id &&
        entry.name === target.name,
      "directory must list every firm once, alphabetically, without ranks",
    );
  }
}

export function validateFans(fans: unknown): void {
  need(
    isPlainObject(fans) &&
      Object.keys(fans).length === 4 &&
      fans.edition === "2026-directory" &&
      fans.status === "collecting" &&
      fans.min_ratings === 5 &&
      Array.isArray(fans.entries) &&
      fans.entries.length === 0,
    "initial aggregate must contain no inferred scores",
  );
}

export function build(root: string = ROOT, options: { check?: boolean } = {}): number {
  const investorsDir = join(root, "data/investors");
  const paths = readdirSync(investorsDir)
    .filter((name) => name.endsWith(".yaml"))
    .sort()
    .map((name) => join(investorsDir, name));
  need(paths.length >= 40, "at least forty investors required");

  const records: Record<string, InvestorRecord> = {};
  const hosts = new Set<string>();
  for (const filePath of paths) {
    const filename = filePath.slice(investorsDir.length + 1);
    const record = loadYaml(filePath);
    const host = validateInvestor(record, filename);
    const typed = record as unknown as InvestorRecord;
    need(!hosts.has(host) && !Object.hasOwn(records, typed.id), `duplicate investor website or id: ${filename}`);
    hosts.add(host);
    records[typed.id] = typed;
  }

  const tracks = validateTracks(JSON.parse(readFileSync(join(root, "rubric/tracks.json"), "utf8")));
  const edition = loadYaml(join(root, "data/editions/2026-directory.yaml"));
  validateEdition(edition, records);
  validateFans(JSON.parse(readFileSync(join(root, "data/fan-favorites/2026-seed.json"), "utf8")));

  const investors = Object.values(records).sort(compareInvestors);
  const counts: Record<string, number> = {};
  for (const kind of [...KINDS].sort()) {
    counts[kind] = investors.filter((r) => r.investor_type === kind).length;
  }

  const bundles: Record<string, unknown> = {
    "investors.json": {
      edition: edition.id,
      kind: "honorees",
      investors,
    },
    "stats.json": {
      edition: edition.id,
      kind: "honorees",
      total: investors.length,
      by_type: counts,
      tracks: tracks.tracks.map((t) => t.id),
      fan_favorites_status: "collecting",
    },
  };

  const dist = join(root, "dist");
  if (options.check) {
    for (const [name, data] of Object.entries(bundles)) {
      const targetPath = join(dist, name);
      need(existsSync(targetPath), `missing dist/${name}; run node scripts/validate_and_build.ts`);
      const actual = readFileSync(targetPath, "utf8");
      const expected = `${JSON.stringify(data, null, 2)}\n`;
      need(actual === expected, `stale dist/${name}; run node scripts/validate_and_build.ts`);
    }
  } else {
    mkdirSync(dist, { recursive: true });
    for (const [name, data] of Object.entries(bundles)) {
      writeFileSync(join(dist, name), `${JSON.stringify(data, null, 2)}\n`, "utf8");
    }
  }
  return Object.keys(records).length;
}

export function runSelfTest(): void {
  const sampleHost = firstPartyHost("https://www.accessvp.com/portfolio");
  assert.equal(sampleHost, "accessvp.com");
  assert.throws(() => firstPartyHost("http://www.accessvp.com/"), /plain HTTPS URL/);
  assert.throws(() => firstPartyHost("https://www.crunchbase.com/organization/x"), /aggregator source forbidden/);

  assert.equal(bayesianScore([]), 3);
  assert.equal(bayesianScore(Array.from({ length: 10 }, () => 5)), 4);
  assert.ok(bayesianScore(Array.from({ length: 9 }, () => 5)) < 4);

  const tempDir = mkdtempSync(join(tmpdir(), "investor-self-test-"));
  try {
    const yamlPath = join(tempDir, "sample.yaml");
    writeFileSync(yamlPath, 'id: sample\nname: "Sample"\ntags:\n  - "alpha"\n', "utf8");
    const parsed = loadYaml(yamlPath);
    assert.deepEqual(parsed, { id: "sample", name: "Sample", tags: ["alpha"] });

    writeFileSync(yamlPath, "id: sample\n\tname: bad\n", "utf8");
    assert.throws(() => loadYaml(yamlPath), /unsupported whitespace/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  console.log("validate_and_build.ts --self-test passed.");
}

function main(): void {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === "--self-test") {
      runSelfTest();
      return;
    }
    const isCheck = args.length === 1 && args[0] === "--check";
    need(args.length === 0 || isCheck, "usage: validate_and_build.ts [--check | --self-test]");
    const count = build(ROOT, { check: isCheck });
    console.log(
      `investors: valid (${count} records, unranked directory, two tracks)${isCheck ? "" : "; bundles built"}`,
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`investors: invalid: ${msg}`);
    process.exit(1);
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
