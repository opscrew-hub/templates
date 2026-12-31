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
const CATALOG = {
  commit: "0123456789abcdef0123456789abcdef01234567",
  coreVersion: "0.2.18",
  target: "server",
} as const;
const SERVER =
  "ghcr.io/immich-app/immich-server@sha256:f77527b0defb6cb2a031913d654664096258383d80888cae77c15661b9593907";
const COMPANIONS = ["database", "redis", "immich-machine-learning"];

let entry: CatalogEntry;
let generation: Generation;

function run(catalog: Parameters<typeof generate>[3] = CATALOG): Generation {
  const generated = generate(entry.template, entry.files, entry.sampleInputs, catalog);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

const companion = (name: string) =>
  declaredApp(generation.declared).companions?.find((c) => c.name === name);

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/immich"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the immich template");
  entry = found;
  generation = run();
});

describe("the immich template", () => {
  it("has no blocker from OpsCrew 0.2.15 on, and names the folders and images on one before 0.2.15", () => {
    expect(generation.blockers).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
    expect(coreCheck(run({ ...CATALOG, coreVersion: "0.2.15" }).declared, "0.2.15")).toEqual({
      ok: true,
    });
    const older = run({ commit: CATALOG.commit });
    expect(older.blockers.map((blocker) => blocker.code)).toEqual(["G4", "G6"]);
    expect(coreCheck(older.declared)).toEqual({ ok: true });
  });

  it("runs the server and machine learning in the same version, each image pinned by digest", () => {
    const { images, version } = entry.template;
    expect(images.app?.tag).toBe(`v${version}`);
    expect(images["immich-machine-learning"]?.tag).toBe(`v${version}`);
    expect(Object.keys(images).sort()).toEqual(["app", ...COMPANIONS].sort());
    for (const image of Object.values(images))
      expect(image.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(generation.files.Dockerfile?.match(/^FROM .*$/gm)).toEqual([`FROM ${SERVER}`]);
  });

  it("names its companions as the server looks for them by default", () => {
    // DB_HOSTNAME, REDIS_HOSTNAME and the machine learning address keep Immich's own defaults.
    const declared = declaredApp(generation.declared);
    expect(declared.companions?.map((c) => c.name)).toEqual(COMPANIONS);
    for (const c of declared.companions ?? []) expect(c.publicPorts).toBeUndefined();
  });

  it("runs every container without root, each owning the folders it writes", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile.match(/^USER .*$/gm)).toEqual(["USER root", "USER 1000:1000"]);
    expect(dockerfile).toContain("-o 1000 -g 1000 -m 0750 /data /cache /model-cache ");
    expect(dockerfile).toContain("-o 999 -g 999 -m 0700 /var/lib/postgresql/data\n");
    expect(COMPANIONS.map((name) => companion(name)?.user)).toEqual([
      "999:999",
      "999:1000",
      "1000:1000",
    ]);
  });

  it("makes the kept folders in the app's image, before the companions start", () => {
    // Without a release command each companion makes its own folder, as root, and can't write to it.
    expect(declaredApp(generation.declared).app.releaseCommand).toBe("/bin/true");
  });

  it("keeps the uploads, the cache, the models and the database across deploys", () => {
    expect(declaredApp(generation.declared).storage).toMatchObject({
      volumes: [
        { name: "data", dir: "data", snapshot: "live" },
        { name: "cache", dir: "cache", snapshot: "live" },
        { name: "model-cache", dir: "model-cache", snapshot: "none" },
        { name: "postgresql-data", dir: "var/lib/postgresql/data", snapshot: "stopped" },
      ],
    });
    expect(companion("database")?.volumes).toEqual([
      { volume: "postgresql-data", target: "/var/lib/postgresql/data" },
    ]);
    const learning = companion("immich-machine-learning");
    expect(learning?.volumes).toEqual([{ volume: "model-cache", target: "/model-cache" }]);
    expect(learning?.command).toContain("MACHINE_LEARNING_CACHE_FOLDER=/model-cache");
  });

  it("starts the database as its image does, with upstream's shared memory, before Immich", () => {
    expect(companion("database")?.command).toBeUndefined();
    expect(companion("database")?.shmSizeMb).toBe(128);
    expect(declaredApp(generation.declared).app).toMatchObject({
      dependsOn: ["database"],
      healthTimeoutSeconds: 300,
    });
  });

  it("leaves the database's folder out of snapshots in a Portainer, which can't stop it", () => {
    const { declared } = run({ ...CATALOG, target: "portainer" });
    expect(declaredApp(declared).storage).toMatchObject({
      volumes: [{}, {}, { snapshot: "none" }, { snapshot: "none" }],
    });
    expect(coreCheck(declared, "0.2.18")).toEqual({ ok: true });
  });

  it("gives Immich's official memory: 2 GB to the database, 6 GB in all, 8 GB recommended", () => {
    const companions = (entry.template.companions ?? []).reduce((sum, c) => sum + c.memoryMb, 0);
    expect(companion("database")?.memoryMb).toBeGreaterThanOrEqual(2048);
    const { minimum, recommended } = entry.template.resources.memoryMb;
    expect(companions + minimum).toBeGreaterThanOrEqual(6144);
    expect(companions + recommended).toBe(8192);
  });

  it("registers the administrator before the site opens, then closes Immich's setup", () => {
    // Otherwise the first visitor becomes the administrator, or restores a backup of their own.
    const { Dockerfile = "", "opscrew-start.sh": start = "" } = generation.files;
    const first = generation.files["first-admin.mjs"] ?? "";
    expect(Dockerfile.trimEnd().split("\n").at(-1)).toBe('CMD ["opscrew-start.sh"]');
    expect(start.match(/^[^#\n].*$/gm)).toEqual([
      "set -eu",
      "node /usr/local/lib/opscrew-first-admin.mjs",
      "unset IMMICH_ADMIN_EMAIL IMMICH_ADMIN_PASSWORD",
      "export IMMICH_ALLOW_SETUP=false",
      "exec start.sh",
    ]);
    expect(first).toContain('IMMICH_HOST: "127.0.0.1"');
    // Another port than the health check's, which must not pass while only setup runs.
    expect(first).toContain('IMMICH_PORT: "2284"');
    // The password isn't in what Immich is started with, nor on a command line.
    expect(first).toContain("IMMICH_ADMIN_PASSWORD: password, ...env } = process.env");
    expect(first).toContain('spawn("start.sh", [], {');
  });

  it("gives the database password to the server and the database only, as a reference", () => {
    expect(generation.generatedSecrets).toEqual(["DB_PASSWORD", "IMMICH_ADMIN_PASSWORD"]);
    expect(declaredApp(generation.declared).app.env).toEqual([
      { name: "TZ", secret: false },
      { name: "DB_USERNAME", secret: false },
      { name: "DB_DATABASE_NAME", secret: false },
      { name: "IMMICH_ADMIN_EMAIL", secret: false },
      { name: "IMMICH_ADMIN_PASSWORD", secret: true },
      { name: "DB_PASSWORD", secret: true },
    ]);
    expect(companion("database")?.envFrom).toEqual([
      "DB_USERNAME",
      "DB_DATABASE_NAME",
      "DB_PASSWORD",
    ]);
    for (const name of ["redis", "immich-machine-learning"]) {
      expect(companion(name)?.envFrom).toBeUndefined();
    }
  });

  it("serves port 2283 with the largest upload OpsCrew allows", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 2283,
      healthPath: "/api/server/ping",
      maxBodyMb: 2048,
    });
  });
});
