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
  "dock.mau.dev/maubot/maubot@sha256:a0d77af42a4ccafc369e7ba086caa871acaa5909fdcff88a65b4c9f9e90ebacd";

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/maubot"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has maubot");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, {
    ...CATALOG,
    coreVersion: "0.2.18",
    target: "server",
  });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the maubot example", () => {
  it("is never offered: its bots are made by hand in its web interface after the deploy", () => {
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("bot");
  });

  it("says that it serves a web interface, and checks it where no login is asked", () => {
    expect(entry.template.web).toMatchObject({
      port: 29316,
      healthPath: "/_matrix/maubot/v1/features",
    });
    expect(entry.template.ports).toBeUndefined();
  });

  it("runs the pinned index digest as maubot's own user, with no capability", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}\n`);
    expect(dockerfile).toMatch(/^USER 1337:1337$/m);
    expect(entry.template.app?.capAdd).toBeUndefined();
  });

  it("never runs two copies on one data folder", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({ single: true });
  });

  it("gives maubot its data folder, and ends old sessions with a new password that only its hash keeps", () => {
    expect(generation.files.Dockerfile).toMatch(/^RUN mkdir -p \/data && chown 1337:1337 \/data$/m);
    const start = generation.files["opscrew-entrypoint.py"] ?? "";
    expect(start).toMatch(
      /^if new != current:\n(?: {4}#.*\n)* {4}config\["server"\]\["unshared_secret"\] = "generate"$/m,
    );
    expect(start).toMatch(/^del os\.environ\["MAUBOT_ADMIN_PASSWORD"\]$/m);
  });

  it("keeps /data, fills the address and generates the administrator's password", () => {
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: "data", snapshot: "stopped" },
    });
    expect(generation.variables).toEqual({
      MAUBOT_PUBLIC_URL: "https://bots.example.com",
      MAUBOT_ADMIN_USER: "owner",
    });
    expect(entry.template.secrets).toEqual([
      expect.objectContaining({ env: "MAUBOT_ADMIN_PASSWORD", source: "generated" }),
    ]);
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });
});
