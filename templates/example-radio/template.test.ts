import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type CatalogEntry,
  findSecretShapes,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { CORE_TAG, coreCheck, NEXT_CORE } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };

/** AzuraCast's official image at the 0.24.1 tag, by its index digest: linux/amd64 and linux/arm64. */
const PINS = {
  app: {
    repository: "ghcr.io/azuracast/azuracast",
    tag: "0.24.1",
    digest: "sha256:ed517bef827c9f074370d48f61d1cbba5bb05f40dd04b46b031ec107443583a2",
  },
} as const;

const IMAGE = `${PINS.app.repository}@${PINS.app.digest}`;

/** The folders AzuraCast keeps a station's data in, relative to `WORKDIR /var`. */
const KEPT = [
  "/var/azuracast/stations",
  "/var/lib/mysql",
  "/var/azuracast/storage/uploads",
  "/var/azuracast/backups",
];

let entry: CatalogEntry;

function run(coreVersion?: string): Generation {
  const generated = generate(entry.template, entry.files, entry.sampleInputs, {
    ...CATALOG,
    ...(coreVersion !== undefined && { coreVersion }),
  });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/example-radio"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the AzuraCast template");
  entry = found;
});

describe("the AzuraCast template", () => {
  it("validates as a radio template, never offered: AzuraCast doesn't start with every capability dropped", () => {
    expect(entry.template.id).toBe("example-radio");
    expect(entry.template.name).toBe("AzuraCast");
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("radio");
    expect(entry.template.version).toBe("0.24.1");
    expect(entry.template.upstream.licence).toBe("AGPL-3.0-or-later");
    // AzuraCast's own 20 GB, plus the library four times over for the core's snapshots.
    expect(entry.template.resources).toEqual({
      memoryMb: { minimum: 2048, recommended: 4096 },
      diskGb: 80,
    });
  });

  it("carries the radio module's block: the default mount only, at AzuraCast's default bitrate", () => {
    expect(entry.template.extensions?.radiosrv).toEqual({
      stack: "azuracast",
      frontend: "icecast-kh",
      mountpoints: [{ path: "/radio.mp3", codec: "mp3", bitrateKbps: 192 }],
      maxListeners: 2500,
      publicDirectory: false,
      streamingRoute: "unbuffered",
      dnsOnlyStreamHost: true,
      allowedActions: ["start", "stop", "restart", "backup"],
    });
    expect(findSecretShapes(JSON.stringify(entry.template.extensions?.radiosrv))).toEqual([]);
  });

  it("leaves out the actions AzuraCast does itself: reload, config, skip-track and disconnect-dj", () => {
    const block = entry.template.extensions?.radiosrv as { allowedActions: string[] };
    for (const action of ["reload", "config", "skip-track", "disconnect-dj"]) {
      expect(block.allowedActions).not.toContain(action);
    }
    expect(entry.template.actions.filter((action) => action.includes("."))).toEqual([]);
  });

  it("pins AzuraCast's official image by its index digest", () => {
    expect(entry.template.images).toEqual(PINS);
    expect(run(NEXT_CORE).pins).toEqual(PINS);
  });

  it("runs AzuraCast's image as it is, from `/var`, with no agent, worker or companion", () => {
    const generation = run(NEXT_CORE);
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([`FROM ${IMAGE}`, "WORKDIR /var"]);
    expect(Object.keys(generation.files).sort()).toEqual(["Dockerfile", "opscrew/declared.yaml"]);
    expect(entry.template.workers).toBeUndefined();
    expect(entry.template.companions).toBeUndefined();
    expect(entry.template.settings).toBeUndefined();
    expect(generation.agentSecrets ?? []).toEqual([]);
  });

  describe("generated for core 0.2.15", () => {
    let generation: Generation;
    beforeAll(() => {
      generation = run(NEXT_CORE);
    });

    it("has no blockers on a server, its only target", () => {
      expect(entry.template.targets).toEqual(["server"]);
      expect(generation.blockers).toEqual([]);
    });

    it("serves the web app behind the edge, and publishes only the first station's stream", () => {
      expect(generation.declared.app).toMatchObject({
        port: 80,
        healthPath: "/api/status",
        memoryMb: 4096,
      });
      // No live DJ (8005), SFTP (2022) or HTTPS (443) port: a DJ-only mount never sits idle in
      // the block, and the edge ends TLS.
      expect(generation.declared.app.publicPorts).toEqual([
        { port: 8000, protocol: "tcp", purpose: expect.any(String) },
      ]);
    });

    it("keeps AzuraCast's four data folders and none of its installer caches", () => {
      expect(entry.template.storage?.map((folder) => folder.path)).toEqual(KEPT);
      expect(generation.declared.storage).toEqual({
        volumes: ["stations", "mysql", "uploads", "backups"].map((name, i) => ({
          name,
          dir: KEPT[i]?.slice("/var/".length),
          purpose: expect.any(String),
        })),
      });
    });

    it("writes a declared app that fits the core's 0.2.15 schema", () => {
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file).toEqual(generation.declared);
      expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
    });
  });

  it("reports G3 and G4 without a core version, as every template that needs 0.2.15 does", () => {
    const generation = run();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G3", "G4"]);
    expect(coreCheck(generation.declared, CORE_TAG)).toEqual({ ok: true });
  });

  it("generates both MariaDB passwords, so the bundled database starts and prints none", () => {
    const generation = run(NEXT_CORE);
    expect(generation.generatedSecrets).toEqual(["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"]);
    expect(generation.declared.app.env).toEqual([
      { name: "MYSQL_PASSWORD", secret: true },
      { name: "MYSQL_ROOT_PASSWORD", secret: true },
    ]);
    expect(findSecretShapes(generation.files["opscrew/declared.yaml"] ?? "")).toEqual([]);
  });
});
