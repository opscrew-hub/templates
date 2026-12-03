# The core's declared app schema, copied for the core check

Copied byte for byte from OpsCrew's public repository at its `main` branch, commit
`352955a7ba185300012d329eec3dc294fcc38e7d` (core feature 066, the declared app). No release tag
carries the file yet:

| File here | Path in the core at that commit | Git blob |
|---|---|---|
| `declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `138408993e1598f6864f5d9b383e222a26ad6597` |

`scripts/core-check.ts` validates each generated `opscrew/declared.yaml` against
`declared.schema.json`. Never edit it by hand: once a core release tag carries the file, copy it
again from that tag (the CLI version the control plane's workflow pins), update this table
(`git hash-object <file>` gives the blob) and `CORE_TAG` in `scripts/core-check.ts`.
