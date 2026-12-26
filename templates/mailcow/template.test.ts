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
const NGINX =
  "ghcr.io/mailcow/nginx@sha256:755ea9e05e616c5d6759950eda32f247d661e2c720b319003a36b236ca86a5f1";

/** Every service image of mailcow's Compose file at 2026-11b, by the template's name for it. */
const OTHER_IMAGES = [
  "acme",
  "clamd",
  "dockerapi",
  "dovecot",
  "mariadb",
  "memcached",
  "netfilter",
  "ofelia",
  "olefy",
  "php-fpm",
  "postfix",
  "postfix-tlspol",
  "redis",
  "rspamd",
  "sogo",
  "unbound",
  "watchdog",
];

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/mailcow"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the mailcow template");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the mailcow template", () => {
  it("validates as the catalog's only template here", () => {
    expect(entry.template.id).toBe("mailcow");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("mail");
    expect(entry.template.version).toBe("2026-11b");
  });

  it("names all eighteen images of the release, each pinned by its digest", () => {
    expect(Object.keys(entry.template.images).sort()).toEqual(["app", ...OTHER_IMAGES].sort());
    expect(Object.keys(generation.pins).sort()).toEqual(["app", ...OTHER_IMAGES].sort());
  });

  it("generates a Dockerfile that runs only the nginx image, pinned by its index digest", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([`FROM ${NGINX}`, "WORKDIR /"]);
    expect(Object.keys(generation.files)).toEqual(["Dockerfile", "opscrew/declared.yaml"]);
    expect(generation.pins.app).toEqual({
      repository: "ghcr.io/mailcow/nginx",
      tag: "1.30.7-1",
      digest: NGINX.split("@")[1],
    });
  });

  it("serves nginx's HTTP port behind the edge with mailcow's body limit and memory", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 80,
      healthPath: "/",
      maxBodyMb: 128,
      memoryMb: 8192,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /");
    expect(declaredApp(generation.declared).app.env).toEqual([
      { name: "MAILCOW_HOSTNAME", secret: false },
    ]);
    expect(generation.variables).toEqual({ MAILCOW_HOSTNAME: "mail.example.com" });
  });

  it("keeps the mail ports, what it provides and its mail needs for the preflight", () => {
    expect(generation.requirements.ports?.map((p) => p.port)).toEqual([
      25, 465, 587, 143, 993, 110, 995, 4190,
    ]);
    expect(generation.requirements.provides).toEqual({
      smtp: { submission: 587, implicitTls: 465 },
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

  it("reports blockers G3 (mail ports), G4 (six folders) and G6 (seventeen images)", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G3", "G4", "G6"]);
    const [g3, g4, g6] = generation.blockers;
    expect(g3?.message).toContain("25/tcp");
    expect(g3?.message).toContain("4190/tcp");
    expect(g4?.message).toContain("needs 6");
    for (const name of OTHER_IMAGES) expect(g6?.message).toContain(`\`${name}\``);
    expect(g4).toMatchObject({ folders: expect.any(Array) });
    expect(g4?.code === "G4" && g4.folders).toHaveLength(6);
    expect(g6).toMatchObject({ images: OTHER_IMAGES });
  });
});
