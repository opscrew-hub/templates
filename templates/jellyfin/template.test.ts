import { execFile, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it, vi } from "vitest";

const execFileAsync = promisify(execFile);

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
  "docker.io/jellyfin/jellyfin@sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771";

let entry: CatalogEntry;
let generation: Generation;

function run(change: (inputs: Record<string, unknown>) => void = () => {}): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, {
    ...CATALOG,
    coreVersion: "0.2.18",
    target: "server",
  });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/jellyfin"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Jellyfin template");
  entry = found;
  generation = run();
});

describe("the Jellyfin template", () => {
  it("validates as a media template with GPL-2.0-only licence", () => {
    expect(entry.template.id).toBe("jellyfin");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("media");
    expect(entry.template.version).toBe("12.4");
    expect(entry.template.upstream.licence).toBe("GPL-2.0-only");
  });

  it("tells an owner to check the remote-connection settings before an update", () => {
    const { upgradeNote } = entry.template;
    expect(upgradeNote).toContain("check Jellyfin's remote-connection settings");
    expect(upgradeNote).toContain("proxy_set_header X-Forwarded-For $remote_addr");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Jellyfin image at WORKDIR /srv/jellyfin", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain("USER jellyfin");
    expect(dockerfile).toContain("WORKDIR /srv/jellyfin");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]');
    expect(dockerfile).toContain('CMD ["/jellyfin/jellyfin"]');
    expect(dockerfile).toContain("JELLYFIN_DATA_DIR=/srv/jellyfin/data/config");
    expect(dockerfile).toContain("JELLYFIN_CONFIG_DIR=/srv/jellyfin/data/config/config");
    expect(dockerfile).toContain("JELLYFIN_CACHE_DIR=/srv/jellyfin/data/cache");
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/jellyfin/jellyfin",
        tag: "12.4",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 8096 with /health, keeps /srv/jellyfin/data, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8096,
      healthPath: "/health",
      maxBodyMb: 100,
      memoryMb: 1024,
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      single: true,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: "data", snapshot: "stopped" },
    });
    expect(declaredApp(generation.declared).services).toEqual([]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });

  it("generates the vaulted admin password and fills JELLYFIN_PublishedServerUrl", () => {
    expect(generation.generatedSecrets).toEqual(["JELLYFIN_ADMIN_PASSWORD"]);
    expect(generation.variables).toEqual({
      JELLYFIN_PublishedServerUrl: "https://media.example.com",
      JELLYFIN_ADMIN_USER: "admin",
    });
  });

  it("releaseCommand completes the startup wizard once with JSON escaping and never prints the password", async () => {
    const releaseScript = generation.files["opscrew-release.sh"] ?? "";
    expect(releaseScript).not.toMatch(/set\s+-[a-z]*x/);

    const shBin =
      process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
        ? "C:\\Program Files\\Git\\bin\\sh.exe"
        : "sh";

    const dir = mkdtempSync(join(tmpdir(), "jellyfin-release-"));
    const configDir = join(dir, "config", "config");
    const calls: string[] = [];
    let starting = 2;
    let silent = false;
    let postedUser: { Name?: string; Password?: string } | undefined;

    const server = createServer((req, res) => {
      const url = req.url ?? "";
      calls.push(`${req.method ?? "GET"} ${url}`);
      if (req.method === "GET" && url === "/health") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("Healthy");
        return;
      }
      if (req.method === "GET" && url === "/Startup/FirstUser") {
        // As the real one does while it starts, though /health answers 200 by then.
        if (starting > 0) {
          starting -= 1;
          res.writeHead(503);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Name: "jellyfin" }));
        return;
      }
      if (req.method === "POST" && url === "/Startup/User") {
        if (silent) return;
        let body = "";
        req.on("data", (chunk) => {
          body += String(chunk);
        });
        req.on("end", () => {
          postedUser = JSON.parse(body) as { Name?: string; Password?: string };
          res.writeHead(204);
          res.end();
        });
        return;
      }
      if (req.method === "POST" && url === "/Startup/Complete") {
        writeFileSync(
          join(configDir, "system.xml"),
          "<ServerConfiguration><IsStartupWizardCompleted>true</IsStartupWizardCompleted></ServerConfiguration>\n",
          "utf8",
        );
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const fakeBin = join(dir, "fake-jellyfin.sh");
      writeFileSync(
        fakeBin,
        "#!/bin/sh\ntrap 'exit 0' TERM INT\nwhile :; do sleep 1; done\n",
        "utf8",
      );
      chmodSync(fakeBin, 0o755);

      const releasePath = join(dir, "opscrew-release.sh");
      writeFileSync(releasePath, releaseScript, "utf8");
      chmodSync(releasePath, 0o755);

      const secretValue = `pw"${randomBytes(12).toString("hex")}\\end`;
      const runEnv = {
        ...process.env,
        JELLYFIN_BIN: fakeBin,
        // Git for Windows has no flock.
        ...(process.platform === "win32" ? { JELLYFIN_FLOCK_BIN: "true" } : {}),
        JELLYFIN_BOOTSTRAP_URL: `http://127.0.0.1:${port}`,
        JELLYFIN_BOOTSTRAP_WAIT_SECONDS: "10",
        JELLYFIN_DATA_DIR: join(dir, "config"),
        JELLYFIN_CONFIG_DIR: configDir,
        JELLYFIN_LOG_DIR: join(dir, "config", "log"),
        JELLYFIN_CACHE_DIR: join(dir, "cache"),
        JELLYFIN_MEDIA_DIR: join(dir, "media"),
        JELLYFIN_ADMIN_USER: "admin",
        JELLYFIN_ADMIN_PASSWORD: secretValue,
      };

      const { stdout: firstOut, stderr: firstErr } = await execFileAsync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(firstOut).toContain("Completed initial Jellyfin setup for admin user: admin");
      expect(firstOut + firstErr).not.toContain(secretValue);
      expect(postedUser).toEqual({ Name: "admin", Password: secretValue });
      expect(calls).toEqual([
        "GET /Startup/FirstUser",
        "GET /Startup/FirstUser",
        "GET /Startup/FirstUser",
        "POST /Startup/User",
        "POST /Startup/Complete",
      ]);

      const { stdout: secondOut, stderr: secondErr } = await execFileAsync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(secondOut).toBe("");
      expect(secondOut + secondErr).not.toContain(secretValue);

      // Requests from OpsCrew's proxies carry the visitor's address; a list with entries stays.
      const networkXml = join(configDir, "network.xml");
      const known = (list: string) =>
        `<KnownProxies>${list
          .split(" ")
          .map((range) => `<string>${range}</string>`)
          .join("")}</KnownProxies>`;
      const ranges = known("10.0.0.0/8 172.16.0.0/12 192.168.0.0/16");
      expect(readFileSync(networkXml, "utf8")).toContain(ranges);
      const file = (list: string) => `<NetworkConfiguration>\n  ${list}</NetworkConfiguration>\n`;
      for (const [before, after] of [
        ["<KnownProxies />", ranges],
        ["<KnownProxies></KnownProxies>", ranges],
        ["<KnownProxies>\n  </KnownProxies>", ranges],
        ["<EnableIPv4>true</EnableIPv4>", `<EnableIPv4>true</EnableIPv4>${ranges}`],
        [known("192.0.2.7"), known("192.0.2.7")],
      ] as const) {
        writeFileSync(networkXml, file(before), "utf8");
        await execFileAsync(shBin, [releasePath], { env: runEnv, encoding: "utf8" });
        expect(readFileSync(networkXml, "utf8")).toBe(file(after));
      }
      // An empty file is a missing one. One without settings stays, with a warning.
      for (const [before, after, warning] of [
        ["", ranges, ""],
        ["<NetworkConfiguration />\n", "<NetworkConfiguration />\n", "warning: "],
      ] as const) {
        writeFileSync(networkXml, before, "utf8");
        const { stderr } = await execFileAsync(shBin, [releasePath], {
          env: runEnv,
          encoding: "utf8",
        });
        expect(readFileSync(networkXml, "utf8")).toContain(after);
        expect(stderr.slice(0, 9)).toBe(warning);
      }
      expect(calls).toHaveLength(5);
      expect(readFileSync(join(configDir, "system.xml"), "utf8")).toContain(
        "<IsStartupWizardCompleted>true</IsStartupWizardCompleted>",
      );

      // A server that never gets ready and ignores the request to stop: the release still ends.
      rmSync(join(configDir, "system.xml"));
      rmSync(networkXml);
      starting = 1000;
      writeFileSync(fakeBin, "#!/bin/sh\ntrap '' TERM INT\nwhile :; do sleep 1; done\n", "utf8");
      await expect(
        execFileAsync(shBin, [releasePath], {
          env: {
            ...runEnv,
            JELLYFIN_BOOTSTRAP_WAIT_SECONDS: "1",
            JELLYFIN_BOOTSTRAP_STOP_SECONDS: "1",
          },
          encoding: "utf8",
        }),
      ).rejects.toThrow("was not ready for its first-run setup");

      // Files that no stopped install left stay where they are; those of a stopped one move aside.
      const mark = join(dir, "opscrew-install");
      expect(existsSync(mark)).toBe(true);
      rmSync(mark);
      const kept = join(dir, "config", "data.db");
      writeFileSync(kept, "x", "utf8");
      starting = 0;
      writeFileSync(
        fakeBin,
        "#!/bin/sh\ntrap 'exit 0' TERM INT\nwhile :; do sleep 1; done\n",
        "utf8",
      );
      const run = async () =>
        (await execFileAsync(shBin, [releasePath], { env: runEnv, encoding: "utf8" })).stdout;
      expect(await run()).not.toContain("starting over");
      expect(readFileSync(kept, "utf8")).toBe("x");
      rmSync(join(configDir, "system.xml"));
      writeFileSync(mark, "", "utf8");
      expect(await run()).toContain("starting over");
      expect(existsSync(kept)).toBe(false);
      expect(existsSync(mark)).toBe(false);
      const [stopped] = readdirSync(dir).filter((name) => name.startsWith("config.stopped-"));
      expect(readFileSync(join(dir, stopped ?? "", "data.db"), "utf8")).toBe("x");

      // A server that takes the call and never answers.
      rmSync(join(configDir, "system.xml"));
      silent = true;
      const fails = (env: Record<string, string>) =>
        expect(
          execFileAsync(shBin, [releasePath], { env: { ...runEnv, ...env }, encoding: "utf8" }),
        ).rejects;
      await fails({ JELLYFIN_BOOTSTRAP_POST_SECONDS: "1" }).toThrow(
        "did not finish its first-run setup",
      );
      silent = false;

      if (process.platform === "win32") return;
      const before = readdirSync(dir);
      const holder = spawn("flock", ["-F", `${mark}.lock`, "sleep", "30"], { stdio: "ignore" });
      try {
        await vi.waitFor(() => {
          expect(spawnSync("flock", ["-n", `${mark}.lock`, "true"]).status).toBe(1);
        });
        await fails({}).toThrow("Another release of this app is still running");
      } finally {
        holder.kill();
      }
      await vi.waitFor(() => {
        expect(spawnSync("flock", ["-n", `${mark}.lock`, "true"]).status).toBe(0);
      });

      // Files of another user, which the script can't read, aren't an empty folder.
      if (process.getuid?.() === 0) return;
      const secretDir = join(dir, "config", "root-only");
      mkdirSync(secretDir, { mode: 0o000 });
      try {
        await fails({}).toThrow("must belong to the user jellyfin");
      } finally {
        chmodSync(secretDir, 0o700);
      }
      expect(readdirSync(dir)).toEqual(before);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 40_000);
});
