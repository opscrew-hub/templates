import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  "docker.io/library/debian@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/icecast"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Icecast template");
  entry = found;
  generation = run();
});

describe("the Icecast 2.5.0 template", () => {
  it("validates as an available radio template with GPL-2.0-only licence and RadioSrv metadata", () => {
    expect(entry.template.id).toBe("icecast");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("radio");
    expect(entry.template.version).toBe("2.5.0");
    expect(entry.template.upstream.licence).toBe("GPL-2.0-only");
    expect(entry.template.extensions?.radiosrv).toEqual({
      stack: "icecast",
      frontend: "icecast",
      mountpoints: [{ path: "/radio.mp3", codec: "mp3", bitrateKbps: 128 }],
      maxListeners: 250,
      publicDirectory: false,
      streamingRoute: "unbuffered",
      dnsOnlyStreamHost: true,
      allowedActions: ["start", "stop", "restart", "reload", "backup", "config"],
    });
  });

  it("exposes one HTTP port and keeps one folder so only core blocker G1 applies", () => {
    expect(generation.declared.app).toMatchObject({
      port: 8000,
      healthPath: "/status-json.xsl",
      memoryMb: 256,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(generation.declared.storage).toEqual({ files: { dir: "icecast" } });
    expect(generation.declared.services).toEqual([]);
    expect(generation.requirements.ports).toBeUndefined();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1"]);
  });

  it("pins the multi-arch Debian image and SHA-256-verifies both official Xiph tarballs", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE} AS builder`);
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain(
      "ARG LIBIGLOO_SHA256=ea22e9119f7a2188810f99100c5155c6762d4595ae213b9ac29e69b4f0b87289",
    );
    expect(dockerfile).toContain(
      "ARG ICECAST_SHA256=d9aa07c7429aec19d950ff6fd425c371f77158cd34ff220fc191b2c186c67c7a",
    );
    expect(dockerfile).toContain("WORKDIR /var/lib");
    expect(dockerfile).toContain("USER icecast");
    expect(dockerfile).toContain("EXPOSE 8000");
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/library/debian",
        tag: "trixie-slim",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("generates all three vaulted passwords and emits the expected non-secret settings", () => {
    expect(generation.generatedSecrets).toEqual([
      "ICECAST_ADMIN_PASSWORD",
      "ICECAST_RELAY_PASSWORD",
      "ICECAST_SOURCE_PASSWORD",
    ]);
    expect(generation.variables).toEqual({
      ICECAST_HOSTNAME: "stream.example.com",
      ICECAST_LOCATION: "Berlin",
      ICECAST_ADMIN_EMAIL: "ops@example.com",
      ICECAST_ADMIN_USER: "admin",
      ICECAST_MAX_CLIENTS: "250",
      ICECAST_MAX_SOURCES: "2",
      ICECAST_PUBLIC_DIRECTORY: "false",
    });
  });

  it("passes the core compatibility check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("renders XML-escaped runtime config without printing secrets and refuses missing secrets", () => {
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(entrypoint).not.toMatch(/set\s+-[a-z]*x/);

    const shBin =
      process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
        ? "C:\\Program Files\\Git\\bin\\sh.exe"
        : "sh";

    const dir = mkdtempSync(join(tmpdir(), "icecast-entrypoint-"));
    try {
      const binDir = join(dir, "bin");
      const dataDir = join(dir, "data");
      const runDir = join(dir, "run");
      const scriptPath = join(dir, "opscrew-entrypoint.sh");
      const recordPath = join(dir, "invocations.log");
      const capturedXmlPath = join(dir, "captured.xml");

      mkdirSync(binDir, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(runDir, { recursive: true });
      writeFileSync(scriptPath, entrypoint, "utf8");
      chmodSync(scriptPath, 0o755);

      const fakeXmllint = join(binDir, "xmllint");
      writeFileSync(
        fakeXmllint,
        `#!/bin/sh\necho "xmllint $*" >> "${recordPath.replace(/\\/g, "/")}"\n`,
        "utf8",
      );
      chmodSync(fakeXmllint, 0o755);

      const fakeIcecast = join(binDir, "icecast");
      writeFileSync(
        fakeIcecast,
        `#!/bin/sh\necho "icecast $*" >> "${recordPath.replace(/\\/g, "/")}"\ncp "$2" "${capturedXmlPath.replace(/\\/g, "/")}"\n`,
        "utf8",
      );
      chmodSync(fakeIcecast, 0o755);

      const srcSecret = `${randomBytes(6).toString("hex")}&<>"'src`;
      const relaySecret = `${randomBytes(6).toString("hex")}&relay`;
      const adminSecret = `${randomBytes(6).toString("hex")}<admin>`;
      const pathSep = process.platform === "win32" ? ";" : ":";
      const baseEnv = {
        ...process.env,
        PATH: `${binDir}${pathSep}${process.env.PATH ?? ""}`,
        TMPDIR: runDir,
        ICECAST_DATA_DIR: dataDir,
        ICECAST_HOSTNAME: "stream.example.com",
        ICECAST_LOCATION: "A & B <Studio>",
        ICECAST_ADMIN_EMAIL: "ops@example.com",
        ICECAST_ADMIN_USER: "admin",
        ICECAST_MAX_CLIENTS: "250",
        ICECAST_MAX_SOURCES: "2",
        ICECAST_PUBLIC_DIRECTORY: "false",
        ICECAST_SOURCE_PASSWORD: srcSecret,
        ICECAST_RELAY_PASSWORD: relaySecret,
        ICECAST_ADMIN_PASSWORD: adminSecret,
      };

      const stdout = execFileSync(shBin, [scriptPath], { env: baseEnv, encoding: "utf8" });
      expect(stdout).not.toContain(srcSecret);
      expect(stdout).not.toContain(relaySecret);
      expect(stdout).not.toContain(adminSecret);

      const xml = readFileSync(capturedXmlPath, "utf8");
      expect(xml).toContain("<location>A &amp; B &lt;Studio&gt;</location>");
      expect(xml).toContain(
        `<source-password>${srcSecret.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")}</source-password>`,
      );
      expect(xml).toContain(
        `<relay-password>${relaySecret.replace(/&/g, "&amp;")}</relay-password>`,
      );
      expect(xml).toContain(
        `<admin-password>${adminSecret.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</admin-password>`,
      );
      expect(xml).toContain("<port>8000</port>");
      expect(xml).not.toContain("yp-directory");

      const calls = readFileSync(recordPath, "utf8");
      expect(calls).toContain("xmllint --noout ");
      expect(calls).toContain("icecast -c ");

      // Turning public directory on includes Xiph's YP block.
      execFileSync(shBin, [scriptPath], {
        env: { ...baseEnv, ICECAST_PUBLIC_DIRECTORY: "true" },
        encoding: "utf8",
      });
      expect(readFileSync(capturedXmlPath, "utf8")).toContain(
        '<yp-directory url="https://dir.xiph.org/cgi-bin/yp-cgi">',
      );

      // Missing a required secret refuses startup cleanly without echoing anything sensitive.
      const missingEnv = { ...baseEnv };
      delete (missingEnv as Record<string, string | undefined>).ICECAST_ADMIN_PASSWORD;
      expect(() =>
        execFileSync(shBin, [scriptPath], { env: missingEnv, stdio: "pipe", encoding: "utf8" }),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
