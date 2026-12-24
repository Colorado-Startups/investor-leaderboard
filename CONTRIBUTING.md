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
| ✅ Run | `npx tsc --noEmit && node tools/checks.ts && node scripts/validate_and_build.ts --check && node --test scripts/test_investors.ts`. |
| 🔐 Protect | Do not add contact data, personal details, raw deals, application records, or keys. |

Venturus is an AI-powered Hero Agent run by Colorado Startups. Its remote registry URL is planned (not deployed by this repository yet); local stdio tools run against tracked public bundles in `dist/`. Sign off commits with `git commit -s` and disclose agent assistance in a pull request.
