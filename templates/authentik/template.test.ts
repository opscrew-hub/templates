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
  "ghcr.io/goauthentik/server@sha256:2621c13c611ef730d1c8bbc807bd4d7e2e786738347352f1c9cc05dcbd005398";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/authentik"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the authentik template");
  entry = found;
  generation = run();
});

describe("the authentik template", () => {
  it("validates as an available identity template with MIT licence and optional SMTP", () => {
    expect(entry.template.id).toBe("authentik");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("identity");
    expect(entry.template.version).toBe("2026.11.0");
    expect(entry.template.upstream.licence).toBe("MIT");
    expect(entry.template.smtp?.need).toBe("optional");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch authentik image at WORKDIR /", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "USER root",
      "RUN install -d -o 1000 -g 1000 -m 0750 /data",
      "COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/",
      "COPY --chown=root:root --chmod=0644 opscrew-grants.py /usr/local/lib/opscrew-grants.py",
      "USER 1000",
      "WORKDIR /",
      'ENTRYPOINT ["dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]',
      'CMD ["server"]',
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew-grants.py",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "ghcr.io/goauthentik/server",
        tag: "2026.11.0",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 9000 with /-/health/ready/, runs a worker from the same image, pairs with PostgreSQL, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 9000,
      healthPath: "/-/health/ready/",
      maxBodyMb: 50,
      memoryMb: 1024,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).processes.workers).toEqual([
      { name: "worker", command: "worker", memoryMb: 512 },
    ]);
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
    ]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("migrates only in the release command, by full path so it also runs in a Portainer stack", () => {
    expect(declaredApp(generation.declared).app.releaseCommand).toBe(
      "/usr/local/bin/opscrew-release.sh",
    );
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(entrypoint).toContain('sh | /*) exec "$@" ;;');
    expect(entrypoint).toContain("python -m lifecycle.migrate\n  exec python /usr/local/lib/");
    expect(generation.files["opscrew-grants.py"]).toContain("GRANT MAINTAIN ON %s TO app_runtime");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell, not a JavaScript template
    expect(entrypoint).toContain("${AUTHENTIK_SKIP_MIGRATIONS:-true}");
    expect(generation.files["opscrew-release.sh"]).toContain("AUTHENTIK_SKIP_MIGRATIONS=false");
  });

  it("generates secret key and bootstrap admin password and bridges PostgreSQL and SMTP", () => {
    expect(generation.generatedSecrets).toEqual([
      "AUTHENTIK_BOOTSTRAP_PASSWORD",
      "AUTHENTIK_SECRET_KEY",
    ]);
    expect(generation.variables).toEqual({
      AUTHENTIK_WEB__BASE_URL: "https://id.example.com",
      AUTHENTIK_BOOTSTRAP_EMAIL: "admin@example.com",
      AUTHENTIK_EMAIL__HOST: "smtp.example.com",
      AUTHENTIK_EMAIL__PORT: "587",
      SMTP_TLS: "starttls",
      AUTHENTIK_EMAIL__FROM: "auth@example.com",
    });

    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(entrypoint).not.toMatch(/set\s+-[a-z]*x/);
    expect(entrypoint).toContain("export AUTHENTIK_STORAGE__FILE__PATH=/data");
    expect(entrypoint).toContain("export AUTHENTIK_POSTGRESQL__HOST=");
    expect(entrypoint).toContain("export AUTHENTIK_EMAIL__USE_TLS=true");
    expect(entrypoint).toContain('exec ak "$@"');
  });

  it("generates cleanly when optional SMTP is omitted", () => {
    const withoutSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(withoutSmtp.variables).toEqual({
      AUTHENTIK_WEB__BASE_URL: "https://id.example.com",
      AUTHENTIK_BOOTSTRAP_EMAIL: "admin@example.com",
    });
    expect(coreCheck(withoutSmtp.declared)).toEqual({ ok: true });
  });
});
