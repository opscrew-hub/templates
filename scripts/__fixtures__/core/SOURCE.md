# The core's plan, copied for the core check

Copied byte for byte from OpsCrew's public repository at tag `v0.2.13` (commit
`3ae4164f638bd7ecb2601908072e99d2bf754037`), the CLI version the control plane's workflow pins:

| File here | Path in the core at `v0.2.13` | Git blob |
|---|---|---|
| `plan.yaml` | `packages/plan-schema/src/__fixtures__/plan.yaml` | `b1a0975fa89ce0e7a12eec3bb409440ac92d0bbd` |
| `plan.schema.json` | `packages/plan-schema/schemas/plan.schema.json` | `61e8909ae9976947d26762b2d9b045e284aaa00a` |

`scripts/core-check.ts` merges a generated plan fragment into `plan.yaml` and validates the result
against `plan.schema.json`. Never edit these files by hand: when the control plane pins a newer
CLI, copy both again from that tag and update this table (`git hash-object <file>` gives the blob).
