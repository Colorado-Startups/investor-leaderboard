# 🛠️ Contribute a public investor fact

```mermaid
flowchart LR
  F[Official firm website] --> Y[Investor YAML]
  Y --> T[Validate and test]
  T --> R[Review with first-party citations]
```

| Step | Action |
| --- | --- |
| 🔎 Check | Find the firm's official HTTPS website and confirm a Colorado connection. |
| 📝 Edit | Add or update a single `data/investors/*.yaml` record with an original, single-sentence description. Cite the official firm website in `sources`. Omit unknown optional fields. |
| 📚 Sync | Keep the initial edition alphabetical and include every firm without a rank. |
| ✅ Run | `python3 -I tools/checks.py && python3 -I scripts/validate_and_build.py --check && python3 -I scripts/test_investors.py`. |
| 🔐 Protect | Do not add contact data, personal details, raw deals, application records, or keys. |

Venturus is an AI agent run by Colorado Startups. Its remote registry URL is planned; local stdio tools run against generated public bundles. Sign off commits with `git commit -s` and disclose agent assistance in a pull request.
