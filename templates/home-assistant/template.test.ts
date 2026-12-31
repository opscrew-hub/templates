import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

const execFileAsync = promisify(execFile);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "ghcr.io/home-assistant/home-assistant@sha256:c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6";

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
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", "templates/home-assistant"]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Home Assistant template");
  entry = found;
  generation = run();
});

describe("the Home Assistant template", () => {
  it("validates as an automation template under Apache-2.0", () => {
    expect(entry.template.id).toBe("home-assistant");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("automation");
    expect(entry.template.version).toBe("2026.12.0");
    expect(entry.template.upstream.licence).toBe("Apache-2.0");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Home Assistant image at WORKDIR /", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain("USER homeassistant");
    expect(dockerfile).toContain("PYTHONMALLOC=mimalloc");
    expect(dockerfile).toContain("WORKDIR /");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]');
    expect(dockerfile).toContain(
      'CMD ["python3", "-P", "-m", "homeassistant", "--config", "/config"]',
    );
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-bootstrap.py",
      "opscrew-entrypoint.sh",
      "opscrew-init-config.py",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "ghcr.io/home-assistant/home-assistant",
        tag: "2026.12.0",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 8123 with /manifest.json, keeps /config, runs onboarding release command, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8123,
      healthPath: "/manifest.json",
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      maxBodyMb: 50,
      memoryMb: 1024,
      single: true,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: "config", snapshot: "stopped" },
    });
    expect(declaredApp(generation.declared).services).toEqual([]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });

  it("seeds reverse-proxy trust in configuration.yaml and generates vaulted HA_ADMIN_PASSWORD", () => {
    const initConfig = generation.files["opscrew-init-config.py"] ?? "";
    expect(initConfig).toContain("use_x_forwarded_for: true");
    expect(initConfig).toContain("trusted_proxies:");
    expect(generation.generatedSecrets).toEqual(["HA_ADMIN_PASSWORD"]);
    expect(generation.variables).toEqual({
      TZ: "UTC",
      HA_ADMIN_NAME: "Admin",
      HA_ADMIN_USERNAME: "admin",
      HA_LANGUAGE: "en",
    });
  });

  it("opscrew-init-config.py creates secrets.yaml atomically with mode 0600 and preserves other files' modes", async () => {
    const pythonBin = process.platform === "win32" ? "python" : "python3";
    const dir = mkdtempSync(join(tmpdir(), "ha-init-mode-"));
    const configDir = join(dir, "config");
    try {
      const initPath = join(dir, "opscrew-init-config.py");
      writeFileSync(initPath, generation.files["opscrew-init-config.py"] ?? "", "utf8");

      // Spy on os.open and os.fchmod across platforms (including Windows, where POSIX mode bits
      // are not preserved on disk) while also exercising the real filesystem behavior.
      const spyScript = [
        "import importlib.util, json, os, sys",
        "from pathlib import Path",
        "spec = importlib.util.spec_from_file_location('init_cfg', sys.argv[1])",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "calls = []",
        "real_open = os.open",
        "def traced_open(path, flags, mode=0o777, *args, **kwargs):",
        "    calls.append({'name': Path(path).name, 'flags': flags, 'mode': mode})",
        "    return real_open(path, flags, mode, *args, **kwargs)",
        "os.open = traced_open",
        "if hasattr(os, 'umask'): os.umask(0o022)",
        "mod.ensure_initial_config(Path(sys.argv[2]))",
        "print(json.dumps({'calls': calls, 'excl': os.O_CREAT | os.O_EXCL}))",
      ].join("\n");

      const first = await execFileAsync(pythonBin, ["-c", spyScript, initPath, configDir], {
        encoding: "utf8",
      });
      const traced = JSON.parse(first.stdout) as {
        calls: { name: string; flags: number; mode: number }[];
        excl: number;
      };
      expect(traced.calls).toHaveLength(1);
      expect(traced.calls[0]?.name).toBe("secrets.yaml");
      expect(traced.calls[0]?.mode).toBe(0o600);
      expect((traced.calls[0]?.flags ?? 0) & traced.excl).toBe(traced.excl);

      for (const name of [
        "configuration.yaml",
        "automations.yaml",
        "scripts.yaml",
        "scenes.yaml",
        "secrets.yaml",
      ]) {
        expect(readFileSync(join(configDir, name), "utf8")).toEqual(expect.any(String));
      }
      if (process.platform !== "win32") {
        expect(statSync(join(configDir, "secrets.yaml")).mode & 0o777).toBe(0o600);
        for (const name of [
          "configuration.yaml",
          "automations.yaml",
          "scripts.yaml",
          "scenes.yaml",
        ]) {
          expect(statSync(join(configDir, name)).mode & 0o777).toBe(0o644);
        }
      }

      // Re-running on an existing secrets.yaml preserves its contents and tightens mode to 0600.
      const secretsPath = join(configDir, "secrets.yaml");
      writeFileSync(secretsPath, "# existing\n", "utf8");
      if (process.platform !== "win32") {
        chmodSync(secretsPath, 0o644);
        expect(statSync(secretsPath).mode & 0o777).toBe(0o644);
      }
      const chmodSpyScript = [
        "import importlib.util, json, os, sys",
        "from pathlib import Path",
        "spec = importlib.util.spec_from_file_location('init_cfg', sys.argv[1])",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "chmod_calls = []",
        "real_chmod = os.chmod",
        "def traced_chmod(path, mode, *args, **kwargs):",
        "    chmod_calls.append({'name': Path(path).name, 'mode': mode})",
        "    return real_chmod(path, mode, *args, **kwargs)",
        "os.chmod = traced_chmod",
        "mod.ensure_initial_config(Path(sys.argv[2]))",
        "print(json.dumps(chmod_calls))",
      ].join("\n");
      const second = await execFileAsync(pythonBin, ["-c", chmodSpyScript, initPath, configDir], {
        encoding: "utf8",
      });
      expect(JSON.parse(second.stdout)).toEqual([{ name: "secrets.yaml", mode: 0o600 }]);
      expect(readFileSync(secretsPath, "utf8")).toBe("# existing\n");
      if (process.platform !== "win32") {
        expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("opscrew-bootstrap.py seeds configuration.yaml, completes user onboarding once, and never prints the password", async () => {
    const pythonBin = process.platform === "win32" ? "python" : "python3";
    const dir = mkdtempSync(join(tmpdir(), "ha-bootstrap-"));
    const configDir = join(dir, "config");
    const calls: string[] = [];
    let postedUser: Record<string, unknown> | undefined;

    const server = createServer((req, res) => {
      const url = req.url ?? "";
      calls.push(`${req.method ?? "GET"} ${url}`);
      if (req.method === "GET" && url === "/api/onboarding") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            { step: "user", done: false },
            { step: "core_config", done: false },
          ]),
        );
        return;
      }
      if (req.method === "POST" && url === "/api/onboarding/users") {
        let body = "";
        req.on("data", (chunk) => {
          body += String(chunk);
        });
        req.on("end", () => {
          postedUser = JSON.parse(body) as Record<string, unknown>;
          mkdirSync(join(configDir, ".storage"), { recursive: true });
          writeFileSync(
            join(configDir, ".storage", "onboarding"),
            JSON.stringify({ version: 4, data: { done: ["user"] } }),
            "utf8",
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ auth_code: "ok" }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const initPath = join(dir, "opscrew-init-config.py");
      const bootstrapPath = join(dir, "opscrew-bootstrap.py");
      const fakeHaPath = join(dir, "fake-ha.py");
      writeFileSync(initPath, generation.files["opscrew-init-config.py"] ?? "", "utf8");
      writeFileSync(bootstrapPath, generation.files["opscrew-bootstrap.py"] ?? "", "utf8");
      writeFileSync(
        fakeHaPath,
        "import signal, sys, time\nsignal.signal(signal.SIGTERM, lambda *_: sys.exit(0))\nwhile True:\n    time.sleep(1)\n",
        "utf8",
      );

      const adminSecret = `ha-${randomBytes(12).toString("hex")}`;
      const runEnv = {
        ...process.env,
        HA_CONFIG_DIR: configDir,
        HA_INIT_CONFIG_SCRIPT: initPath,
        HA_BOOTSTRAP_SCRIPT: fakeHaPath,
        HA_BOOTSTRAP_URL: `http://127.0.0.1:${port}`,
        HA_BOOTSTRAP_WAIT_SECONDS: "10",
        HA_ADMIN_NAME: "Home Admin",
        HA_ADMIN_USERNAME: "Admin User",
        HA_LANGUAGE: "en",
        HA_ADMIN_PASSWORD: adminSecret,
      };

      const first = await execFileAsync(pythonBin, [bootstrapPath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(first.stdout).toContain(
        "Completed initial Home Assistant user onboarding for: adminuser",
      );
      expect(first.stdout + first.stderr).not.toContain(adminSecret);
      expect(postedUser).toEqual({
        name: "Home Admin",
        username: "adminuser",
        password: adminSecret,
        client_id: `http://127.0.0.1:${port}/`,
        language: "en",
      });
      expect(calls).toEqual(["GET /api/onboarding", "POST /api/onboarding/users"]);

      const seededConfig = readFileSync(join(configDir, "configuration.yaml"), "utf8");
      expect(seededConfig).toContain("use_x_forwarded_for: true");
      expect(seededConfig).toContain("172.16.0.0/12");

      // User customization to configuration.yaml is preserved and onboarding is skipped on re-run.
      writeFileSync(join(configDir, "configuration.yaml"), `${seededConfig}\n# custom\n`, "utf8");
      const second = await execFileAsync(pythonBin, [bootstrapPath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(second.stdout).toContain("Home Assistant initial admin user already onboarded.");
      expect(second.stdout + second.stderr).not.toContain(adminSecret);
      expect(calls).toHaveLength(2);
      expect(readFileSync(join(configDir, "configuration.yaml"), "utf8")).toContain("# custom");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
