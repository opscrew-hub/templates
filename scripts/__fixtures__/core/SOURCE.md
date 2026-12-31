# The core's declared app schema, copied for the core check

Copied byte for byte from OpsCrew's public repository at release tag `v0.2.14` (commit
`4dc6b550b59c8eb50ff637cbf911ab103d466ae8`, which ships core feature 066 — the declared app — and
core feature 068 — apps without a web process):

| File here | Path in the core at that tag | Git blob |
|---|---|---|
| `declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `a1a684fe12a45c1f2483e3aa403c903dfdfd20fd` |

The core's next release, 0.2.15, adds public ports, named volumes and companions (core features
067, 069 and 070), the app's added capabilities (`app.capAdd`), and game server console settings
(`game`). Its schema is copied byte for byte from release tag `v0.2.15` (commit
`97485c95077af6b3e2b9d81dc89bce53358b1fe7`), so generation for that release can be checked now:

| File here | Path in the core at that tag | Git blob |
|---|---|---|
| `0.2.15/declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `867e408371732f22aad88e9069a559e08d4d55c9` |

OpsCrew `0.2.16` (published on npm as `opscrew@0.2.16`) adds bare-metal LinuxGSM game server
declarations (`game.runtime: "linuxgsm"`, `game.linuxgsm.serverScript`, allowlisted `aptPackages`,
and systemd memory/CPU caps; core feature 082). Its schema is copied byte for byte from
`opscrew-hub/opscrew` at release tag `v0.2.16` (SHA-256
`b5945223b908686c9226e90734f503b35ef66b9aedf47d6b6a86a2c56216eb9c`):

| File here | Path in `opscrew-hub/opscrew` at `v0.2.16` | Git blob |
|---|---|---|
| `0.2.16/declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `5bb8b6569d14c47fac5048b065a1de52cd12c5d0` |

OpsCrew `0.2.17` (published on npm as `opscrew@0.2.17`) widens the bare-metal LinuxGSM
`game.linuxgsm.aptPackages` allowlist from 30 to 54 Debian/Ubuntu packages. Its schema is copied
byte for byte from `opscrew-hub/opscrew` at release tag `v0.2.17` (SHA-256
`f1e4d2058d286588f5e6d05c3fbffb25cc40d8783dfda839bf90cd5e51b23ea7`):

| File here | Path in `opscrew-hub/opscrew` at `v0.2.17` | Git blob |
|---|---|---|
| `0.2.17/declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `2ab3475ad563ed5275ab0146f8663b69140e4058` |

Once the dashboard's workflow pins `v0.2.15`, make it the released schema above.

OpsCrew `0.2.18` adds dedicated mailcow mail server declarations (`mailServer` with
`runtime: "mailcow"`, `hostname`, `domain`, and `timezone`; core feature 103), an app that stops its
old version before the new one starts (`app.single`), one whose answers never end
(`app.streaming`), and where the edge looks for the names bots
probe for (`security.probeRule`), a longer wait for a new version (`app.healthTimeoutSeconds`), and what an
app's own database needs (`app.dependsOn`, `snapshot` in `storage.files` and `storage.volumes[]`, `companions[].shmSizeMb`),
a health check that waits until a LinuxGSM game runs (`app.healthCheck.kind: linuxgsm`), and the
RCON dialects of more games (`game.rcon.dialect`), the answers of Rust, 7 Days to Die and FiveM
in Docker (`game.rcon.protocol`), and those of a game that sends them with packet id 0
(`game.rcon.zeroId`). Its schema is copied
byte for byte from `opscrew-hub/opscrew`'s `main` at commit `0dccdb5229660384cfe0fa527854fc61b39e0219`
(SHA-256 `da48d4278b66b0420a0dcdfc603082b95099023fe476439dd27591cc826babb4`). Replace it with the one
at tag `v0.2.18` when that is released:

| File here | Path in `opscrew-hub/opscrew` | Git blob |
|---|---|---|
| `0.2.18/declared.schema.json` | `packages/plan-schema/schemas/declared.schema.json` | `4d591f5beda0b9d0eca042de009b9226f7c2f662` |

`scripts/core-check.ts` validates each generated `opscrew/declared.yaml` against
`declared.schema.json`. Never edit it by hand: when a newer core release tag updates the file, copy
it again from that tag (the CLI version the dashboard's workflow pins), update this table
(`git hash-object <file>` gives the blob) and `CORE_TAG` in `scripts/core-check.ts`.
