# The core's declared app schema, copied for the core check

Copied byte for byte from OpsCrew's public repository at release tag `v0.2.14` (commit
`4dc6b550b59c8eb50ff637cbf911ab103d466ae8`, which ships core feature 066 — the declared app — and
core feature 068 — apps without a web process):

| File here | Path in the core at that tag | Git blob |
|---|---|---|
| `declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `a1a684fe12a45c1f2483e3aa403c903dfdfd20fd` |

`scripts/core-check.ts` validates each generated `opscrew/declared.yaml` against
`declared.schema.json`. Never edit it by hand: when a newer core release tag updates the file, copy
it again from that tag (the CLI version the control plane's workflow pins), update this table
(`git hash-object <file>` gives the blob) and `CORE_TAG` in `scripts/core-check.ts`.
