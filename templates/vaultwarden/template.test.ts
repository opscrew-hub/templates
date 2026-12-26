import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CatalogEntry,
  declaredApp,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "docker.io/vaultwarden/server@sha256:56a42f2a8c00a9cdc4ba9e4bcbbe752799d2fa602544b380aa487ca1013ff950";

let entry: CatalogEntry;
let generation: Generation;

function run(change: (inputs: Record<string, unknown>) => void = () => {}): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/vaultwarden"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Vaultwarden template");
  entry = found;
  generation = run();
});

describe("the Vaultwarden template", () => {
  it("validates as an available identity template with optional SMTP", () => {
    expect(entry.template.id).toBe("vaultwarden");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("identity");
    expect(entry.template.smtp?.need).toBe("optional");
    expect(entry.template.upstream.licence).toBe("AGPL-3.0-only");
  });

  it("generates a Dockerfile pinned to the multi-arch Vaultwarden image at WORKDIR /", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "COPY --chown=root:root --chmod=0755 opscrew-release.sh /usr/local/bin/opscrew-release.sh",
      "WORKDIR /",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/vaultwarden/server",
        tag: "1.38.0",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 80 with /alive, persists /data, and pairs with PostgreSQL", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 80,
      healthPath: "/alive",
      maxBodyMb: 100,
      memoryMb: 256,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
    ]);
  });

  it("migrates only in the release command, by full path so it also runs in a Portainer stack", () => {
    expect(declaredApp(generation.declared).app.releaseCommand).toBe(
      "/usr/local/bin/opscrew-release.sh",
    );
    const script = generation.files["opscrew-release.sh"] ?? "";
    expect(script).not.toMatch(/set\s+-[a-z]*x/);
    expect(script).toContain("GRANT USAGE, CREATE ON SCHEMA public TO app_runtime;");
    // The project's own data folder stays out of it.
    expect(script).toContain("export DATA_FOLDER=/tmp/opscrew-release");
  });

  it("closes public signups by default, fills DOMAIN from url, and generates ADMIN_TOKEN", () => {
    expect(generation.variables).toEqual({
      DOMAIN: "https://vault.example.com",
      SIGNUPS_ALLOWED: "false",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_SECURITY: "starttls",
      SMTP_FROM: "vaultwarden@example.com",
    });
    expect(generation.generatedSecrets).toEqual(["ADMIN_TOKEN"]);
  });

  it("maps STARTTLS, implicit TLS and none to Vaultwarden's SMTP_SECURITY values", () => {
    const security = (tls: string, port: number) =>
      run((inputs) => {
        const smtp = inputs.smtp as Record<string, unknown>;
        smtp.tls = tls;
        smtp.port = port;
      }).variables.SMTP_SECURITY;
    expect(security("starttls", 587)).toBe("starttls");
    expect(security("implicit", 465)).toBe("force_tls");
    expect(security("none", 25)).toBe("off");
  });

  it("generates without SMTP when omitted and matches the core declared schema", () => {
    const noSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(noSmtp.variables).toEqual({
      DOMAIN: "https://vault.example.com",
      SIGNUPS_ALLOWED: "false",
    });
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });
});
