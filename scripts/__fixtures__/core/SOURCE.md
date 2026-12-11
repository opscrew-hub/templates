# The core's declared app schema, copied for the core check

Copied byte for byte from OpsCrew's public repository at release tag `v0.2.14` (commit
`4dc6b550b59c8eb50ff637cbf911ab103d466ae8`, which ships core feature 066 — the declared app — and
core feature 068 — apps without a web process):

| File here | Path in the core at that tag | Git blob |
|---|---|---|
| `declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `a1a684fe12a45c1f2483e3aa403c903dfdfd20fd` |

The core's next release, 0.2.15, adds public ports, named volumes and companions (core features
067, 069 and 070). Its schema is copied byte for byte from the core's `main` branch at commit
`19a154486902046afd78aadf9a3ce03b8e94ba87`, before its tag, so generation for that release can be
checked now:

| File here | Path in the core at that commit | Git blob |
|---|---|---|
| `0.2.15/declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `488a04a11f924ba6d09550bd771f7fa190b701a2` |

It was copied again from commit `7be380e018660817563a38b306f48c781e0d6551`, which adds the app's
own added capabilities (`app.capAdd`); the file there is Git blob
`d6ab622514b34031e4cb53492522aba3a29a0133`.

Once `v0.2.15` is tagged, copy it again from the tag and make it the released schema above.

`scripts/core-check.ts` validates each generated `opscrew/declared.yaml` against
`declared.schema.json`. Never edit it by hand: when a newer core release tag updates the file, copy
it again from that tag (the CLI version the control plane's workflow pins), update this table
(`git hash-object <file>` gives the blob) and `CORE_TAG` in `scripts/core-check.ts`.
