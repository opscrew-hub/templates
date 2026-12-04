import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CatalogEntry,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "codeberg.org/forgejo/forgejo@sha256:39362ab93a94c0c9b8b330d2a877ddbb3f02fa8c0cba1b8d686d437b39f36a04";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/forgejo"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Forgejo template");
  entry = found;
  generation = run();
});

describe("the Forgejo template", () => {
  it("validates as an available git template with optional SMTP", () => {
    expect(entry.template.id).toBe("forgejo");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("git");
    expect(entry.template.smtp?.need).toBe("optional");
    expect(entry.template.upstream.licence).toBe("GPL-3.0-or-later");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Forgejo image at WORKDIR /var/lib", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "USER root",
      "COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh",
      "USER 1000:1000",
      "WORKDIR /var/lib",
      'ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]',
      "CMD []",
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "codeberg.org/forgejo/forgejo",
        tag: "17.0.2-rootless",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 3000 with /api/healthz, persists /var/lib/gitea, and pairs with PostgreSQL", () => {
    expect(generation.declared.app).toMatchObject({
      port: 3000,
      healthPath: "/api/healthz",
      maxBodyMb: 100,
      memoryMb: 512,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(generation.declared.storage).toEqual({ files: { dir: "gitea" } });
    expect(generation.declared.services).toEqual([{ kind: "postgres", memoryMb: 512 }]);
  });

  it("locks the installer, disables public registration by default, and bridges PostgreSQL and SMTP", () => {
    expect(generation.variables).toEqual({
      FORGEJO__server__DOMAIN: "git.example.com",
      FORGEJO__server__ROOT_URL: "https://git.example.com",
      FORGEJO__service__DISABLE_REGISTRATION: "true",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_PROTOCOL: "smtp+starttls",
      SMTP_FROM: "forgejo@example.com",
    });
    expect(generation.generatedSecrets).toEqual(["FORGEJO_SECRET_KEY"]);
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(entrypoint).toContain("export FORGEJO__security__INSTALL_LOCK=true");
    expect(entrypoint).toContain("export FORGEJO__server__DISABLE_SSH=true");
    expect(entrypoint).toContain("export FORGEJO__database__DB_TYPE=postgres");
    expect(entrypoint).toContain("export FORGEJO__mailer__ENABLED=true");
  });

  it("maps STARTTLS, implicit TLS and none to Forgejo's mailer PROTOCOL values", () => {
    const protocol = (tls: string, port: number) =>
      run((inputs) => {
        const smtp = inputs.smtp as Record<string, unknown>;
        smtp.tls = tls;
        smtp.port = port;
      }).variables.SMTP_PROTOCOL;
    expect(protocol("starttls", 587)).toBe("smtp+starttls");
    expect(protocol("implicit", 465)).toBe("smtps");
    expect(protocol("none", 25)).toBe("smtp");
  });

  it("generates without SMTP when omitted and matches the core declared schema", () => {
    const noSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(noSmtp.variables).toEqual({
      FORGEJO__server__DOMAIN: "git.example.com",
      FORGEJO__server__ROOT_URL: "https://git.example.com",
      FORGEJO__service__DISABLE_REGISTRATION: "true",
    });
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1"]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });
});
