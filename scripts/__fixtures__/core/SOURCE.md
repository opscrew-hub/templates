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

Once `v0.2.15` is tagged, copy it again from the tag and make it the released schema above.

One exception to "byte for byte": `0.2.15/declared.schema.json` also has the top-level `game`
(`{ console?: "linuxgsm" | "attach" }`, no other key), added by hand with a `$comment` saying so.
The core's lead decided it on 2026-12-10 and it ships in core 0.2.15 with the game agent's console
relay (ADR 0043's amendment of that day), but no commit of the core had it yet. The blob above is
that of the copy before the hand edit. The re-sync from the `v0.2.15` tag replaces it.

`scripts/core-check.ts` validates each generated `opscrew/declared.yaml` against
`declared.schema.json`. Never edit `declared.schema.json` by hand, except as noted above for
0.2.15: when a newer core release tag updates the file, copy it again from that tag (the CLI version the control plane's workflow pins), update this table
(`git hash-object <file>` gives the blob) and `CORE_TAG` in `scripts/core-check.ts`.
