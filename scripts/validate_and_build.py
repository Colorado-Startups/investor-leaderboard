#!/usr/bin/env python3
"""Validate the public directory and build deterministic, unranked JSON bundles."""
import datetime
from decimal import Decimal
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
KINDS = {"vc", "angel-group", "growth-equity", "accelerator", "micro-vc", "corporate-vc", "impact-fund", "family-office"}
STAGES = {"pre-seed", "seed", "series-a", "series-b", "growth-late"}
CHECK_SIZES = {"under-500k", "500k-1m", "1m-3m", "3m-15m", "15m-50m", "over-50m"}
AUM_RANGES = {"under-50m", "50m-100m", "100m-250m", "250m-500m", "500m-1b", "over-1b"}
REGION_SLUGS = {"photon-mountain", "space-peak", "fusion-canyon", "genome-basin", "aero-plateau", "therma-mesa", "elsewhere"}
AGGREGATORS = {"crunchbase.com", "pitchbook.com", "cbinsights.com", "tracxn.com", "zoominfo.com", "owler.com", "apollo.io", "rocketreach.co", "linkedin.com", "wikipedia.org"}
CRITERIA = {
    "founder_friendliness": "0.20", "process_speed": "0.15", "post_invest_support": "0.15",
    "colorado_commitment": "0.15", "domain_insight": "0.15", "follow_on_network": "0.10",
    "communication_trust": "0.10",
}
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")


def need(condition, message):
    if not condition:
        raise ValueError(message)


def scalar(text):
    if text.startswith('"'):
        value = json.loads(text)
        need(isinstance(value, str), "expected quoted string")
        return value
    if re.fullmatch(r"[0-9]+", text):
        return int(text)
    need(bool(SLUG.fullmatch(text)), f"unsupported YAML scalar: {text}")
    return text


def load_yaml(path):
    """Parse only this catalog's plain YAML subset; fail closed on unsupported syntax."""
    raw = path.read_text(encoding="utf-8").splitlines()
    lines = []
    for n, line in enumerate(raw, 1):
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        need("\t" not in line and indent % 2 == 0 and line == line.rstrip(), f"{path}:{n}: unsupported whitespace")
        lines.append((indent, line.strip()))

    def pair(text):
        key, sep, value = text.partition(":")
        need(sep and SLUG.fullmatch(key.replace("_", "-")), f"{path}: invalid YAML mapping")
        need(not value or value.startswith(" "), f"{path}: mapping needs a space")
        return key, value.strip()

    def block(i, level):
        need(i < len(lines) and lines[i][0] == level, f"{path}: invalid indentation")
        sequence = lines[i][1].startswith("- ")
        result = [] if sequence else {}
        while i < len(lines) and lines[i][0] == level:
            text = lines[i][1]
            if sequence:
                need(text.startswith("- "), f"{path}: mixed YAML sequence")
                item = text[2:]
                if item.startswith('"'):
                    result.append(scalar(item))
                    i += 1
                else:
                    key, value = pair(item)
                    need(bool(value), f"{path}: empty sequence mapping")
                    row = {key: scalar(value)}
                    i += 1
                    if i < len(lines) and lines[i][0] > level:
                        more, i = block(i, level + 2)
                        need(isinstance(more, dict) and key not in more, f"{path}: duplicate field")
                        row.update(more)
                    result.append(row)
            else:
                need(not text.startswith("- "), f"{path}: mixed YAML mapping")
                key, value = pair(text)
                need(key not in result, f"{path}: duplicate field {key}")
                i += 1
                if value:
                    result[key] = scalar(value)
                    need(i >= len(lines) or lines[i][0] <= level, f"{path}: unexpected nesting")
                else:
                    need(i < len(lines), f"{path}: empty field {key}")
                    result[key], i = block(i, level + 2)
        need(i == len(lines) or lines[i][0] < level, f"{path}: invalid indentation")
        return result, i

    need(bool(lines), f"{path}: empty document")
    parsed, end = block(0, 0)
    need(end == len(lines), f"{path}: trailing YAML content")
    return parsed


def first_party_host(url):
    need(isinstance(url, str), "source URL must be a string")
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower().removeprefix("www.")
    need(parsed.scheme == "https" and host and parsed.username is None and parsed.password is None
         and parsed.port is None and not parsed.fragment and not any(c.isspace() for c in url), "source must use a plain HTTPS URL")
    need(not any(host == blocked or host.endswith("." + blocked) for blocked in AGGREGATORS),
         f"aggregator source forbidden: {host}")
    return host


def string(value, field, limit=220):
    need(isinstance(value, str) and 0 < len(value) <= limit and value == value.strip(), f"invalid {field}")


def string_list(value, field):
    need(isinstance(value, list) and bool(value), f"{field} must be a nonempty list")
    for item in value:
        string(item, field)
    need(len(value) == len(set(value)), f"{field} has duplicates")


def validate_investor(record, filename):
    need(isinstance(record, dict), "investor must be a mapping")
    required = {"id", "name", "website", "hq_city", "investor_type", "stages", "sectors", "description", "sources"}
    optional = {"founded_year", "check_size", "aum_range", "colorado_portfolio", "region"}
    need(required <= record.keys() and record.keys() <= required | optional, f"{filename}: missing or unknown investor fields")
    need(isinstance(record["id"], str) and SLUG.fullmatch(record["id"]) and filename == record["id"] + ".yaml", f"{filename}: id mismatch")
    for field, maximum in (("name", 120), ("hq_city", 60), ("description", 220)):
        string(record[field], field, maximum)
    need(record["investor_type"] in KINDS, "invalid investor type")
    string_list(record["stages"], "stages")
    need(set(record["stages"]) <= STAGES, "invalid stage")
    string_list(record["sectors"], "sectors")
    need(all(len(s) <= 60 for s in record["sectors"]), "sector too long")
    if "colorado_portfolio" in record:
        string_list(record["colorado_portfolio"], "colorado_portfolio")
    if "region" in record:
        need(isinstance(record["region"], str) and record["region"] in REGION_SLUGS, "invalid region")
    if "founded_year" in record:
        year = record["founded_year"]
        need(type(year) is int and 1950 <= year <= 2100, "invalid founding year")
    for key, allowed in (("check_size", CHECK_SIZES), ("aum_range", AUM_RANGES)):
        if key in record:
            need(record[key] in allowed, f"invalid {key}")
    description = record["description"]
    need(description.endswith(".") and not re.search(r"[0-9\u2013\u2014-]", description)
         and description.count(".") == 1, "description must be one sentence without digits or dashes")
    host = first_party_host(record["website"])
    string_list(record["sources"], "sources")
    need(all(first_party_host(source) == host for source in record["sources"]), "sources must be official firm domains")
    return host


def validate_tracks(tracks):
    need(isinstance(tracks, dict) and isinstance(tracks.get("tracks"), list) and len(tracks["tracks"]) == 2, "two tracks required")
    capital, fans = tracks["tracks"]
    need(capital.get("id") == "colorado-capital-deployed" and capital.get("window_years") == 3
         and capital.get("metric") == "verified_usd_deployed_into_colorado_headquartered_companies"
         and capital.get("currency") == "USD" and "out-of-state investments are excluded" in capital.get("headquarters_rule", "")
         and capital.get("collection_month") == "March" and capital.get("collection") == "Private D1 form"
         and "Paul" in capital.get("verification", "") and capital.get("announcement") == "Early April"
         and capital.get("raw_deal_sheets_purge_days_after_publish") == 90, "Colorado-only capital policy changed")
    need(fans.get("id") == "fan-favorites" and fans.get("rating_scale") == {"min": 1, "max": 5}
         and fans.get("min_verified_ratings") == 10 and fans.get("bayesian") == {"m": 10, "prior_mean": 3}
         and fans.get("verification") == ["Turnstile", "One-click email verification"], "rating policy changed")
    criteria = fans.get("criteria", [])
    need(len(criteria) == len(CRITERIA) and {item["id"] for item in criteria} == set(CRITERIA), "seven criteria required")
    need(all(Decimal(str(item["weight"])) == Decimal(CRITERIA[item["id"]]) for item in criteria)
         and sum((Decimal(str(item["weight"])) for item in criteria), Decimal(0)) == Decimal("1.00"), "criteria weights must total exactly 1.00")
    return tracks


def bayesian_score(ratings, m=10, prior=3):
    """Neutral-prior smoothing of verified, weighted individual ratings."""
    need(type(m) is int and m > 0 and 1 <= prior <= 5, "invalid Bayesian parameters")
    need(all(isinstance(x, (int, float)) and not isinstance(x, bool) and 1 <= x <= 5 for x in ratings), "rating out of range")
    return (sum(ratings) + m * prior) / (len(ratings) + m)


def eligible_fan_score(verified_ratings, tracks):
    """Return a public score only after the verified minimum is reached."""
    fans = validate_tracks(tracks)["tracks"][1]
    if len(verified_ratings) < fans["min_verified_ratings"]:
        return None
    criteria = fans["criteria"]
    scores = []
    for rating in verified_ratings:
        need(isinstance(rating, dict) and set(rating) == set(CRITERIA), "seven ratings required")
        need(all(type(value) in (int, float) and 1 <= value <= 5 for value in rating.values()), "rating out of range")
        scores.append(float(sum((Decimal(str(rating[item["id"]])) * Decimal(str(item["weight"]))
                                 for item in criteria), Decimal(0))))
    return bayesian_score(scores, m=fans["bayesian"]["m"], prior=fans["bayesian"]["prior_mean"])


def validate_edition(edition, records):
    need(isinstance(edition, dict), "invalid edition")
    need(set(edition) == {"id", "title", "kind", "published", "summary", "method", "entries"}, "edition fields changed")
    need(edition["id"] == "2026-directory" and edition["kind"] == "honorees", "initial directory must be unranked")
    need(edition["published"] == "2026-12-09" and datetime.date.fromisoformat(edition["published"]), "invalid publication date")
    for field, limit in (("title", 120), ("summary", 400), ("method", 1200)):
        string(edition[field], field, limit)
    expected = sorted(records.values(), key=lambda r: (r["name"].casefold(), r["id"]))
    need(edition["entries"] == [{"investor": r["id"], "name": r["name"]} for r in expected], "directory must list every firm once, alphabetically, without ranks")


def validate_fans(fans):
    need(fans == {"edition": "2026-directory", "status": "collecting", "min_ratings": 10, "entries": []}, "initial aggregate must contain no inferred scores")


def build(root=ROOT, check=False):
    paths = sorted((root / "data/investors").glob("*.yaml"))
    need(len(paths) >= 40, "at least forty investors required")
    records, hosts = {}, set()
    for path in paths:
        record = load_yaml(path)
        host = validate_investor(record, path.name)
        need(host not in hosts and record["id"] not in records, f"duplicate investor website or id: {path.name}")
        hosts.add(host)
        records[record["id"]] = record
    tracks = validate_tracks(json.loads((root / "rubric/tracks.json").read_text()))
    edition = load_yaml(root / "data/editions/2026-directory.yaml")
    validate_edition(edition, records)
    validate_fans(json.loads((root / "data/fan-favorites/2026-seed.json").read_text()))
    if not check:
        dist = root / "dist"
        dist.mkdir(exist_ok=True)
        investors = sorted(records.values(), key=lambda r: (r["name"].casefold(), r["id"]))
        counts = {kind: sum(r["investor_type"] == kind for r in investors) for kind in sorted(KINDS)}
        bundles = {
            "investors.json": {"edition": edition["id"], "kind": "honorees", "investors": investors},
            "stats.json": {"edition": edition["id"], "kind": "honorees", "total": len(investors), "by_type": counts,
                           "tracks": [t["id"] for t in tracks["tracks"]], "fan_favorites_status": "collecting"},
        }
        for name, data in bundles.items():
            (dist / name).write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return len(records)


if __name__ == "__main__":
    try:
        need(sys.argv[1:] in ([], ["--check"]), "usage: validate_and_build.py [--check]")
        count = build(check="--check" in sys.argv[1:])
        print(f"investors: valid ({count} records, unranked directory, two tracks)" + ("" if "--check" in sys.argv[1:] else "; bundles built"))
    except (ValueError, OSError, KeyError, TypeError, json.JSONDecodeError) as exc:
        print(f"investors: invalid: {exc}", file=sys.stderr)
        sys.exit(1)
