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
  "docker.io/stalwartlabs/stalwart@sha256:7e81ee9912eb3b45eee2e5b75c3c85b316162fdb88257c22a891506d19e4ffa2";

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/stalwart"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Stalwart template");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the Stalwart template", () => {
  it("validates as the catalog's only template here", () => {
    expect(entry.template.id).toBe("stalwart");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("mail");
  });

  it("generates a Dockerfile that runs the pinned index digest, its config in the data folder", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "ENV CONFIG_PATH=/var/lib/stalwart/config.json",
      "WORKDIR /var/lib",
    ]);
    expect(Object.keys(generation.files)).toEqual(["Dockerfile", "opscrew/declared.yaml"]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/stalwartlabs/stalwart",
        tag: "v1.2.2",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves the plain HTTP listener behind the edge and keeps the data folder", () => {
    expect(generation.declared.app).toMatchObject({
      port: 8080,
      healthPath: "/healthz/live",
      memoryMb: 2048,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /var/lib");
    expect(generation.declared.storage).toEqual({ files: { dir: "stalwart" } });
    expect(generation.declared.app.env).toEqual([{ name: "STALWART_HOSTNAME", secret: false }]);
    expect(generation.variables).toEqual({ STALWART_HOSTNAME: "mail.example.com" });
  });

  it("keeps the mail ports, what it provides and its mail needs for the preflight", () => {
    expect(generation.requirements.ports?.map((p) => p.port)).toEqual([25, 465, 993, 995, 4190]);
    expect(generation.requirements.provides).toEqual({
      smtp: { implicitTls: 465 },
    });
    expect(generation.requirements.mail).toEqual({
      inbound: true,
      outbound: true,
      records: ["mx", "spf", "dkim", "dmarc", "ptr"],
    });
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("reports exactly blockers G1 (no declared app) and G3 (the mail ports)", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1", "G3"]);
    expect(generation.blockers[1]?.message).toContain("25/tcp");
  });
});
