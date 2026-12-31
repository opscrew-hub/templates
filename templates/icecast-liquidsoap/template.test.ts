import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type CatalogEntry,
  declaredApp,
  findSecretShapes,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { CORE_TAG, coreCheck, LATEST_CORE, NEXT_CORE } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };

/** The images the template pins, by their index digests. */
const PINS = {
  app: {
    repository: "docker.io/library/debian",
    tag: "trixie-slim",
    digest: "sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0",
  },
  // The same pin as the Icecast template's Node binary.
  node: {
    repository: "docker.io/library/node",
    tag: "26.14.0-trixie-slim",
    digest: "sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389",
  },
  // The official image's index: linux/amd64 and linux/arm64.
  liquidsoap: {
    repository: "docker.io/savonet/liquidsoap",
    tag: "v2.4.7",
    digest: "sha256:df13c9fd44a38b0dc5f7bf6f9123906384bd7618041647ca3fa999d8e1b94797",
  },
} as const;

const pinned = (name: keyof typeof PINS) => `${PINS[name].repository}@${PINS[name].digest}`;

/** Liquidsoap's own folder: kept, mounted at this path in the companion and in the app. */
const LIQUIDSOAP_DIR = "/var/lib/liquidsoap";

/**
 * The SHA-256 of the radio agent's file, LF line ends: the same build as the Icecast template's,
 * copied byte for byte. A new build is a new copy of the file and a new pin.
 */
const AGENT_SHA256 = "6fa7133f67697bd2edcfd2bc2cc1fa9d7900b2c5a9ae6a0f40fae4196cb6d8d0";
const AGENT = "opscrew-radio-agent.mjs";
const AGENT_COMMAND = `/opt/opscrew-radio-agent/node /opt/opscrew-radio-agent/${AGENT}`;

/** The files of the station page, in the app's image. */
const PAGE_FILES = ["index.html", "page.css", "page.js", "server.mjs"].map(
  (name) => `station-page/${name}`,
);

let entry: CatalogEntry;

function run(coreVersion?: string, settings: Record<string, boolean> = {}): Generation {
  const inputs = {
    ...entry.sampleInputs,
    settings: { ...entry.sampleInputs.settings, ...settings },
  };
  const generated = generate(entry.template, entry.files, inputs, {
    ...CATALOG,
    ...(coreVersion !== undefined && { coreVersion }),
  });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

/** The radio block's mountpoints, as the radio module reads them. */
function mountpoints(): { path: string; codec: string; bitrateKbps: number }[] {
  const block = entry.template.extensions?.radiosrv as
    | { mountpoints: { path: string; codec: string; bitrateKbps: number }[] }
    | undefined;
  if (block === undefined) throw new Error("the template has a radio block");
  return block.mountpoints;
}

/** The Liquidsoap companion as the template declares it. */
function liquidsoap() {
  const companion = entry.template.companions?.find((c) => c.image === "liquidsoap");
  if (companion === undefined) throw new Error("the template has a Liquidsoap companion");
  return companion;
}

/** The starter script: the companion's arguments, each a Liquidsoap expression, joined. */
function script(): string {
  return (liquidsoap().command ?? []).join("\n");
}

const bashBin =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\bash.exe")
    ? "C:\\Program Files\\Git\\bin\\bash.exe"
    : "bash";
const pathSep = process.platform === "win32" ? ";" : ":";
const tmp = mkdtempSync(
  join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "icecast-liquidsoap-entrypoint-"),
);

/** Generated per run: no password-shaped literal lives in the repository. */
const SECRETS = {
  ICECAST_SOURCE_PASSWORD: `${randomBytes(6).toString("hex")}&<>"'src`,
  ICECAST_RELAY_PASSWORD: `${randomBytes(6).toString("hex")}&relay`,
  ICECAST_ADMIN_PASSWORD: `${randomBytes(6).toString("hex")}<admin>`,
};

/** The worker `name`'s command, as the template declares it. */
function workerCommand(name: string): string {
  const worker = entry.template.workers?.find((w) => w.name === name);
  if (worker === undefined) throw new Error(`the template has a worker ${name}`);
  return worker.command;
}

let runs = 0;

/**
 * Runs the generated entrypoint with fake `xmllint`, `icecast` and `haproxy` on `PATH`, and returns
 * what it printed, the arguments each fake got, and the `icecast.xml` it handed to Icecast. The fake
 * Icecast ends at once, as one that crashed, and the fake HAProxy only when it is stopped.
 */
function startEntrypoint(env: Record<string, string | undefined> = {}) {
  const dir = join(tmp, `run-${runs++}`);
  const binDir = join(dir, "bin");
  const dataDir = join(dir, "data");
  const runDir = join(dir, "run");
  const scriptPath = join(dir, "opscrew-entrypoint.sh");
  const recordPath = join(dir, "invocations.log").replace(/\\/g, "/");
  const capturedXmlPath = join(dir, "captured.xml").replace(/\\/g, "/");
  for (const folder of [binDir, dataDir, runDir]) mkdirSync(folder, { recursive: true });
  writeFileSync(scriptPath, run().files["opscrew-entrypoint.sh"] ?? "", "utf8");
  chmodSync(scriptPath, 0o755);
  writeFileSync(join(binDir, "xmllint"), `#!/bin/sh\necho "xmllint $*" >> "${recordPath}"\n`);
  chmodSync(join(binDir, "xmllint"), 0o755);
  writeFileSync(
    join(binDir, "icecast"),
    `#!/bin/sh\necho "icecast $*" >> "${recordPath}"\nenv >> "${recordPath}"\ncp "$2" "${capturedXmlPath}"\nsleep 1\n`,
  );
  chmodSync(join(binDir, "icecast"), 0o755);
  writeFileSync(
    join(binDir, "haproxy"),
    `#!/bin/sh\necho "haproxy $*, at most $STATION_MAX_CONNECTIONS" >> "${recordPath}"\nenv >> "${recordPath}"\nexec sleep 20\n`,
  );
  chmodSync(join(binDir, "haproxy"), 0o755);

  const { stdout, stderr, status } = spawnSync(bashBin, [scriptPath], {
    env: {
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
      ...SECRETS,
      ...env,
    },
    stdio: "pipe",
    encoding: "utf8",
  });
  if (!existsSync(capturedXmlPath)) throw new Error(stderr);
  return {
    status,
    output: stdout + stderr,
    calls: readFileSync(recordPath, "utf8"),
    xml: readFileSync(capturedXmlPath, "utf8"),
  };
}

const xmlEscape = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

beforeAll(async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", "templates/icecast-liquidsoap"]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Icecast with Liquidsoap template");
  entry = found;
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("the Icecast with Liquidsoap template", () => {
  it("validates as an available radio template with the radio module's metadata", () => {
    expect(entry.template.id).toBe("icecast-liquidsoap");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("radio");
    expect(entry.template.version).toBe("2.5.0");
    // The library, plus the copies the core's snapshots keep on the same disk (template.yaml).
    expect(entry.template.resources.diskGb).toBe(40);
    // Icecast's, Liquidsoap's and HAProxy's, and the Node binary's the workers run on.
    expect(entry.template.upstream.licence).toBe("GPL-2.0-only AND GPL-2.0-or-later AND MIT");
    expect(entry.template.upgradeNote).toMatch(/proxy, a CDN or a tunnel is refused/);
    expect(entry.template.upgradeNote).not.toMatch(/music|snapshot/);
    // What an owner has to know about the page the update brings.
    expect(entry.template.upgradeNote).toMatch(/\/studio\/, on the internet/);
    expect(entry.template.upgradeNote).toContain("STATION_PAGE_PASSWORD");
    expect(entry.template.web?.streaming).toBe(true);
    expect(entry.template.extensions?.radiosrv).toEqual({
      stack: "icecast-liquidsoap",
      frontend: "icecast",
      mountpoints: [{ path: "/radio.mp3", codec: "mp3", bitrateKbps: 128 }],
      maxListeners: 250,
      publicDirectory: false,
      streamingRoute: "unbuffered",
      dnsOnlyStreamHost: true,
      allowedActions: ["start", "stop", "restart", "reload", "backup", "config"],
    });
  });

  it("leaves skip-track and disconnect-dj out: they are the station page's, not the module's", () => {
    const block = entry.template.extensions?.radiosrv as { allowedActions: string[] };
    expect(block.allowedActions).not.toContain("skip-track");
    expect(block.allowedActions).not.toContain("disconnect-dj");
    expect(script()).not.toMatch(/server\.(telnet|socket)/);
    expect(script()).not.toMatch(/\bserver\.register\b|interactive\./);
  });

  it("pins Debian, the official Node image and the official Liquidsoap image by their index digests", () => {
    expect(entry.template.images).toEqual(PINS);
    expect(run(NEXT_CORE).pins).toEqual(PINS);
  });

  describe("generated for core 0.2.15", () => {
    let generation: Generation;
    beforeAll(() => {
      generation = run(NEXT_CORE);
    });

    it("has no blockers", () => {
      expect(generation.blockers).toEqual([]);
    });

    it("runs Liquidsoap as the companion `liquidsoap`, with its four variables and its own folder", () => {
      const envFrom = [
        "ICECAST_SOURCE_PASSWORD",
        "STATION_CONTROL_SECRET",
        "STATION_LIVE_DJ",
        "STATION_DJ_PASSWORD",
      ];
      expect(liquidsoap().envFrom).toEqual(envFrom);
      expect(declaredApp(generation.declared).companions).toEqual([
        {
          name: "liquidsoap",
          image: PINS.liquidsoap,
          memoryMb: 512,
          command: liquidsoap().command,
          envFrom,
          volumes: [{ volume: "liquidsoap", target: LIQUIDSOAP_DIR }],
        },
      ]);
      expect(declaredApp(generation.declared).storage).toEqual({
        volumes: [
          { name: "icecast", dir: "icecast", purpose: expect.any(String) },
          { name: "liquidsoap", dir: "liquidsoap", purpose: expect.any(String) },
        ],
      });
      // The same volumes from core 0.2.18: a station keeps its data, and its music stays in every
      // snapshot, taken while it plays, on both targets.
      expect(declaredApp(run("0.2.18").declared).storage).toEqual({
        volumes: [
          { name: "icecast", dir: "icecast", purpose: expect.any(String), snapshot: "live" },
          { name: "liquidsoap", dir: "liquidsoap", purpose: expect.any(String), snapshot: "live" },
        ],
      });
    });

    it("publishes no port but the web port: neither the DJ's nor the page's handlers", () => {
      expect(entry.template.ports).toBeUndefined();
      expect(declaredApp(generation.declared).app.publicPorts).toBeUndefined();
      for (const companion of declaredApp(generation.declared).companions ?? []) {
        expect(companion.publicPorts).toBeUndefined();
      }
      expect(declaredApp(generation.declared).app).toMatchObject({
        port: 8000,
        healthPath: "/status-json.xsl",
      });
    });

    it("writes a declared app that fits the core's 0.2.15 schema", () => {
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file).toEqual(generation.declared);
      expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
    });
  });

  it("reports G4 and G6 without a core version, as every template that needs 0.2.15 does", () => {
    const generation = run();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G4", "G6"]);
    expect(generation.blockers.find((blocker) => blocker.code === "G6")).toMatchObject({
      images: ["liquidsoap"],
    });
    expect(generation.declared).not.toHaveProperty("companions");
    expect(coreCheck(generation.declared, CORE_TAG)).toEqual({ ok: true });
  });

  describe("the starter script", () => {
    it("is Liquidsoap expressions, one per argument, each short enough for the core", () => {
      const command = liquidsoap().command ?? [];
      expect(command.length).toBeGreaterThan(0);
      for (const argument of command) {
        expect(argument.length).toBeLessThanOrEqual(512);
        // An argument the image's entrypoint would read as an option, or as a script file.
        expect(argument).not.toMatch(/^-/);
        expect(argument).not.toMatch(/\.liq$/);
      }
    });

    it("plays the music folder, falls back to the fallback folder, both in Liquidsoap's own folder", () => {
      const folder = entry.template.storage?.find((f) => f.image === "liquidsoap");
      expect(folder?.path).toBe(LIQUIDSOAP_DIR);
      expect(folder?.purpose).toContain("fallback/");
      expect(script()).toContain(
        `fallback([playlist(reload=60, "${LIQUIDSOAP_DIR}/music"), playlist(reload=60, "${LIQUIDSOAP_DIR}/fallback")])`,
      );
    });

    it("looks for missing audio once a reload, never on every check: no `single`, no `request`", () => {
      // `single(fallible=true, …)` makes a new request each time the source is checked, so a
      // missing file logs about 11 lines a second; a playlist logs its failure once a reload.
      expect(script()).not.toMatch(/\bsingle\(|\brequest\./);
      expect(script().match(/playlist\(reload=60, /g)).toHaveLength(2);
    });

    it("streams each block mountpoint to Icecast at `app` with the source password from its variable", () => {
      const outputs = [
        ...script().matchAll(
          /output\.icecast\(%mp3\(bitrate=(\d+)\), fallible=true, host="app", port=(\d+), password=environment\.get\("([A-Z_]+)"\), mount="([^"]+)", radio\)/g,
        ),
      ].map(([, bitrate, port, env, mount]) => ({
        bitrate: Number(bitrate),
        port: Number(port),
        env,
        mount,
      }));
      expect(outputs).toEqual(
        mountpoints().map(({ path, bitrateKbps }) => ({
          bitrate: bitrateKbps,
          port: entry.template.web?.port,
          env: "ICECAST_SOURCE_PASSWORD",
          mount: path,
        })),
      );
      expect(script().match(/output\./g)).toHaveLength(mountpoints().length);
      expect(mountpoints().every(({ codec }) => codec === "mp3")).toBe(true);
    });

    it("holds no secret: the password reaches it only as a variable of its envFrom", () => {
      expect(findSecretShapes(script())).toEqual([]);
      for (const value of Object.values(SECRETS)) expect(script()).not.toContain(value);
      expect(
        script().match(/password=(?!environment\.get\("[A-Z_]+"\)|dj_password\b)/g),
      ).toBeNull();
    });

    it("takes a live DJ only with the setting on, ahead of the tracks on the same mount", () => {
      const setting = entry.template.settings?.find((s) => s.key === "live-dj");
      expect(setting).toMatchObject({ env: "STATION_LIVE_DJ", type: "boolean", default: false });
      expect(script().match(/input\.harbor/g)).toHaveLength(1);
      expect(script()).toMatch(
        /if environment\.get\("STATION_LIVE_DJ"\) == "true" and dj_password != "" then input\.harbor\(/,
      );
      expect(script()).toContain("fallback(track_sensitive=false, [null.get(dj), tracks])");
    });

    it("opens the DJ's port only with the setting on, as docs/radio.md adds it by hand", () => {
      const setting = entry.template.settings?.find((s) => s.key === "live-dj");
      const guide = readFileSync(join(ROOT, "docs", "radio.md"), "utf8");
      const part = guide.split("\n### Letting a DJ go live\n")[1]?.split("\n## ")[0] ?? "";
      const added = parse(/```yaml\n([^`]+)```/.exec(part)?.[1] ?? "");
      expect(part.replace(/\s+/g, " ")).toContain(`**${setting?.label}**`);
      for (const core of [NEXT_CORE, LATEST_CORE] as const) {
        const off = declaredApp(run(core).declared);
        const on = run(core, { "live-dj": true });
        const { app, companions } = declaredApp(on.declared);
        expect(app).toEqual(off.app);
        expect(companions).toEqual([{ ...off.companions?.[0], ...added.companions[0] }]);
        expect(on.variables).toEqual({ ...run(core).variables, STATION_LIVE_DJ: "true" });
        expect(coreCheck(on.declared, core)).toEqual({ ok: true });
        expect(on.blockers).toEqual([
          expect.objectContaining({ code: "G3", targets: ["portainer"] }),
        ]);
      }
      // The port, mountpoint and password the script listens with.
      const [, mount, port] = /input\.harbor\("([^"]+)", port=(\d+)/.exec(script()) ?? [];
      const connect = new Map(setting?.opens?.connect.map(({ label, value }) => [label, value]));
      expect(setting?.opens?.port).toBe(Number(port));
      expect(connect.get("Mountpoint")).toBe(mount);
      expect(connect.get("Password")).toBe("STATION_DJ_PASSWORD in the vault");
      expect(setting?.opens?.risk).toMatch(
        /unencrypted, and anyone on the internet can try to guess/,
      );
    });

    it("answers the page's three requests only, each with the secret", () => {
      expect(
        [...script().matchAll(/^control\("([A-Z]+)", "([^"]+)"/gm)].map((m) => m.slice(1)),
      ).toEqual([
        ["GET", "/status"],
        ["POST", "/skip"],
        ["POST", "/disconnect-dj"],
      ]);
      // The one place a handler is registered asks for a secret that isn't empty first.
      expect(script().match(/harbor\.http/g)).toHaveLength(1);
      expect(script()).toMatch(/fun \(req, res\) -> if secret != "" and /);
    });
  });

  describe("the station page", () => {
    it("runs as the worker `studio`, without Icecast's, the agent's or the DJ's secrets", () => {
      const command = workerCommand("studio");
      const kept = (entry.template.secrets ?? [])
        .map((secret) => secret.env)
        .filter((env) => !command.includes(` -u ${env} `));
      expect(kept).toEqual(["STATION_PAGE_PASSWORD", "STATION_CONTROL_SECRET"]);
      expect(command).toContain(
        "/opt/opscrew-radio-agent/node /opt/opscrew-station-page/server.mjs",
      );
    });

    it("leaves Icecast's container without the secrets of the others", () => {
      const cmd = /^CMD (\[.*\])$/m.exec(run(NEXT_CORE).files.Dockerfile ?? "")?.[1] ?? "[]";
      const args: string[] = JSON.parse(cmd);
      expect(args.flatMap((arg) => /^--unset=(.*)$/.exec(arg)?.[1] ?? [])).toEqual([
        "OPSCREW_RADIO_AGENT_TOKEN",
        "STATION_PAGE_PASSWORD",
        "STATION_CONTROL_SECRET",
        "STATION_DJ_PASSWORD",
      ]);
    });

    it("takes files up to the size OpsCrew's edge lets through", async () => {
      const { MAX_FILE_BYTES }: { MAX_FILE_BYTES: number } = await import(
        new URL("./files/station-page/server.mjs", import.meta.url).href
      );
      expect(MAX_FILE_BYTES).toBe((entry.template.web?.maxBodyMb ?? 0) * 1024 * 1024);
    });

    it("is reached by HAProxy at the worker's name, and reaches Liquidsoap on the script's port", () => {
      const { files } = run(NEXT_CORE);
      expect(files["opscrew-haproxy.cfg"]).toContain("server studio studio:8090 ");
      expect(files["station-page/server.mjs"]).toContain("http://liquidsoap:8006");
      expect(script()).toContain("port=8006");
      expect(files["opscrew-haproxy.cfg"]).toContain(`bind :${entry.template.web?.port}\n`);
    });

    // A signal to a shell works on Linux only; the repository's CI runs there.
    it.skipIf(process.platform === "win32")(
      "waits in an earlier image that has no page yet, as after a rollback, and stops at once",
      async () => {
        const child = spawn("sh", ["-c", workerCommand("studio")], { stdio: "ignore" });
        const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
        const early = await Promise.race([
          ended.then(() => "ended"),
          new Promise((resolve) => setTimeout(resolve, 1500, "waits")),
        ]);
        expect(early).toBe("waits");
        child.kill("SIGTERM");
        expect(await ended).toBe(0);
      },
      15_000,
    );
  });

  it("builds the app's image as the Icecast template does, with the agent, never Liquidsoap", () => {
    const dockerfile = run(NEXT_CORE).files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${pinned("app")} AS builder`);
    expect(dockerfile).toContain(
      "ARG ICECAST_SHA256=d9aa07c7429aec19d950ff6fd425c371f77158cd34ff220fc191b2c186c67c7a",
    );
    expect(dockerfile).toContain(
      `COPY --from=${pinned("node")} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-radio-agent/node`,
    );
    expect(dockerfile).not.toContain("liquidsoap");
    expect(dockerfile).toMatch(/^USER icecast$/m);
    expect(dockerfile).toMatch(/^WORKDIR \/var\/lib$/m);
    expect(Object.keys(run(NEXT_CORE).files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew-haproxy.cfg",
      AGENT,
      "opscrew/declared.yaml",
      ...PAGE_FILES,
    ]);
  });

  describe("the radio agent", () => {
    const bytes = readFileSync(new URL(`./files/${AGENT}`, import.meta.url));

    it("is the pinned build, byte for byte, with LF line ends", () => {
      expect(bytes.includes(0x0d), "the file has a CR: check it out with LF line ends").toBe(false);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(AGENT_SHA256);
      expect(run(NEXT_CORE).files[AGENT]).toBe(bytes.toString("utf8"));
    });

    it("runs as the worker `agent` from the app's image, with its two settings and its token", () => {
      const worker = { name: "agent", command: AGENT_COMMAND, memoryMb: 128 };
      expect(entry.template.workers?.map(({ name }) => name)).toEqual(["agent", "studio"]);
      expect(entry.template.workers?.[0]).toEqual(worker);
      const generation = run(NEXT_CORE);
      expect(declaredApp(generation.declared).processes.workers).toEqual(entry.template.workers);
      expect(
        (declaredApp(generation.declared).app.env ?? []).filter((e) =>
          e.name.startsWith("OPSCREW_"),
        ),
      ).toEqual([
        { name: "OPSCREW_RADIOSRV_URL", secret: false },
        { name: "OPSCREW_RADIO_STATION_ID", secret: false },
        { name: "OPSCREW_RADIO_AGENT_TOKEN", secret: true },
      ]);
      expect(generation.agentSecrets).toEqual([
        { env: "OPSCREW_RADIO_AGENT_TOKEN", module: "radiosrv" },
      ]);
    });
  });

  it("generates Icecast's three passwords and the page's three, and holds no secret in a setting", () => {
    const generation = run(NEXT_CORE);
    expect(generation.generatedSecrets).toEqual([
      "ICECAST_ADMIN_PASSWORD",
      "ICECAST_RELAY_PASSWORD",
      "ICECAST_SOURCE_PASSWORD",
      "STATION_CONTROL_SECRET",
      "STATION_DJ_PASSWORD",
      "STATION_PAGE_PASSWORD",
    ]);
    const secretEnvs = (entry.template.secrets ?? []).map((secret) => secret.env);
    for (const [name, value] of Object.entries(generation.variables)) {
      expect(secretEnvs).not.toContain(name);
      expect(findSecretShapes(String(value))).toEqual([]);
    }
    expect(findSecretShapes(generation.files["opscrew/declared.yaml"] ?? "")).toEqual([]);
  });

  describe("the generated icecast.xml", () => {
    it("is XML-escaped, never printed, and checked by xmllint before Icecast starts", () => {
      const { output, calls, xml } = startEntrypoint();
      for (const secret of Object.values(SECRETS)) expect(output).not.toContain(secret);
      expect(xml).toContain(
        `<source-password>${xmlEscape(SECRETS.ICECAST_SOURCE_PASSWORD)}</source-password>`,
      );
      expect(xml).not.toContain("yp-directory");
      expect(calls).toContain("xmllint --noout ");
      expect(calls).toContain("icecast -c ");
    }, 30_000);

    it("runs Icecast and HAProxy without the passwords, and ends when one of the two does", () => {
      const { status, output, calls } = startEntrypoint({ ICECAST_MAX_CLIENTS: "300" });
      expect(calls).toMatch(/^haproxy -db -f \S*opscrew-haproxy\.cfg, at most 500$/m);
      expect(calls).not.toMatch(/_PASSWORD=/);
      expect(output).toContain("Icecast or HAProxy ended by itself");
      expect(status).toBe(1);
    }, 30_000);

    it("declares exactly the block's mountpoints, which Liquidsoap feeds: no mount sits idle", () => {
      const { xml } = startEntrypoint();
      const declared = [
        ...xml.matchAll(
          /<mount type="normal">\s*<mount-name>([^<]*)<\/mount-name>\s*<bitrate>(\d+)<\/bitrate>\s*<\/mount>/g,
        ),
      ].map((match) => ({ path: match[1], bitrateKbps: Number(match[2]) }));
      expect(declared).toEqual(
        mountpoints().map(({ path, bitrateKbps }) => ({ path, bitrateKbps })),
      );
      expect(xml.match(/<mount[ >]/g)).toHaveLength(mountpoints().length);
      for (const { path } of mountpoints()) expect(script()).toContain(`mount="${path}"`);
    }, 30_000);

    it("listens on the loopback only, behind HAProxy's 8000, and answers /admin/ only on 8001", () => {
      const { xml } = startEntrypoint();
      const sockets = [...xml.matchAll(/<listen-socket([^>]*)>([\s\S]*?)<\/listen-socket>/g)].map(
        (match) => [match[1]?.trim(), match[2]?.replace(/\s+/g, "")],
      );
      expect(sockets).toEqual([
        [
          'type="virtual" id="haproxy"',
          "<port>8000</port><client-address>127.0.0.1</client-address>",
        ],
        [
          "",
          "<port>8002</port><bind-address>127.0.0.1</bind-address><trusted-proxy>#haproxy</trusted-proxy>",
        ],
        ["", "<port>8001</port><bind-address>127.0.0.1</bind-address>"],
      ]);
      for (const port of [8000, 8002]) {
        expect(xml).toContain(
          `<resource source="/admin/" prefixmatch="true" port="${port}" destination="/opscrew-admin-refused/"/>`,
        );
      }
    }, 30_000);

    it("refuses to start without a required password, printing none", () => {
      expect(() => startEntrypoint({ ICECAST_SOURCE_PASSWORD: undefined })).toThrow(
        /ICECAST_SOURCE_PASSWORD must be set/,
      );
    }, 30_000);
  });
});
