import { execFileSync } from "node:child_process";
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
  // The same pin as the Stalwart, game and DNS node templates' Node binary.
  node: {
    repository: "docker.io/library/node",
    tag: "26.14.0-trixie-slim",
    digest: "sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389",
  },
} as const;

const pinned = (name: keyof typeof PINS) => `${PINS[name].repository}@${PINS[name].digest}`;

/**
 * The SHA-256 of the radio agent's file as committed here, LF line ends: RadioSrv's build of the
 * agent (its `build.test.ts` pins the same hash), copied byte for byte. A new build is a new copy
 * of the file and a new pin.
 */
const AGENT_SHA256 = "6fa7133f67697bd2edcfd2bc2cc1fa9d7900b2c5a9ae6a0f40fae4196cb6d8d0";
const AGENT = "opscrew-radio-agent.mjs";
const AGENT_COMMAND = `/opt/opscrew-radio-agent/node /opt/opscrew-radio-agent/${AGENT}`;

/** The agent's token: a reference the vault fills with a token of the project's agents. */
const AGENT_TOKEN = {
  key: "agent-token",
  label:
    "A token of one of the project's agents, from the OpsCrew dashboard, which the radio agent reports with",
  env: "OPSCREW_RADIO_AGENT_TOKEN",
  source: "agent",
  module: "radiosrv",
};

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

/** The RadioSrv block's mountpoints, as RadioSrv reads them. */
function mountpoints(): { path: string; codec: string; bitrateKbps: number }[] {
  const block = entry.template.extensions?.radiosrv as
    | { mountpoints: { path: string; codec: string; bitrateKbps: number }[] }
    | undefined;
  if (block === undefined) throw new Error("the template has a RadioSrv block");
  return block.mountpoints;
}

const shBin =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";
const pathSep = process.platform === "win32" ? ";" : ":";
const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "icecast-entrypoint-"));

/** Generated per run: no password-shaped literal lives in the repository. */
const SECRETS = {
  ICECAST_SOURCE_PASSWORD: `${randomBytes(6).toString("hex")}&<>"'src`,
  ICECAST_RELAY_PASSWORD: `${randomBytes(6).toString("hex")}&relay`,
  ICECAST_ADMIN_PASSWORD: `${randomBytes(6).toString("hex")}<admin>`,
};

let runs = 0;

/**
 * Runs the generated entrypoint with fake `xmllint` and `icecast` on `PATH`, and returns what it
 * printed, the arguments each fake got, and the `icecast.xml` it handed to Icecast.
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
    `#!/bin/sh\necho "icecast $*" >> "${recordPath}"\ncp "$2" "${capturedXmlPath}"\n`,
  );
  chmodSync(join(binDir, "icecast"), 0o755);

  const stdout = execFileSync(shBin, [scriptPath], {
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
  return {
    stdout,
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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/icecast"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Icecast template");
  entry = found;
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("the Icecast 2.5.0 template", () => {
  it("validates as an available radio template with RadioSrv metadata", () => {
    expect(entry.template.id).toBe("icecast");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("radio");
    expect(entry.template.version).toBe("2.5.0");
    // Icecast's licence, and the Node binary's the radio agent runs on.
    expect(entry.template.upstream.licence).toBe("GPL-2.0-only AND MIT");
    expect(entry.template.upgradeNote).toMatch(/proxy, a CDN or a tunnel is refused/);
    expect(entry.template.web?.streaming).toBe(true);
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

  it("exposes one HTTP port and keeps one folder so no blockers apply", () => {
    const generation = run();
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8000,
      healthPath: "/status-json.xsl",
      memoryMb: 256,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "icecast" } });
    expect(declaredApp(generation.declared).services).toEqual([]);
    expect(generation.requirements.ports).toBeUndefined();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
  });

  it("pins Debian and the official Node image by their index digests", () => {
    expect(entry.template.images).toEqual(PINS);
    expect(run().pins).toEqual(PINS);
  });

  it("builds Icecast from both SHA-256-verified Xiph tarballs", () => {
    const dockerfile = run().files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${pinned("app")} AS builder`);
    expect(dockerfile).toContain(
      "ARG LIBIGLOO_SHA256=ea22e9119f7a2188810f99100c5155c6762d4595ae213b9ac29e69b4f0b87289",
    );
    expect(dockerfile).toContain(
      "ARG ICECAST_SHA256=d9aa07c7429aec19d950ff6fd425c371f77158cd34ff220fc191b2c186c67c7a",
    );
    expect(Object.keys(run().files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      AGENT,
      "opscrew/declared.yaml",
    ]);
  });

  it("adds the agent and its Node binary to the runtime image, both owned by root and read-only", () => {
    const dockerfile = run().files.Dockerfile ?? "";
    const runtime = dockerfile
      .slice(dockerfile.lastIndexOf(`FROM ${pinned("app")}\n`))
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(runtime).toEqual([
      `FROM ${pinned("app")}`,
      "RUN apt-get update && apt-get install -y --no-install-recommends \\",
      "      ca-certificates \\",
      "      libatomic1 \\",
      "      libcurl4t64 \\",
      "      librhash1 \\",
      "      libspeex1 \\",
      "      libssl3t64 \\",
      "      libtheora0 \\",
      "      libvorbis0a \\",
      "      libxml2 \\",
      "      libxml2-utils \\",
      "      libxslt1.1 \\",
      "    && rm -rf /var/lib/apt/lists/* \\",
      "    && useradd --system --uid 1000 --home-dir /var/lib/icecast --shell /usr/sbin/nologin icecast \\",
      "    && install -d -o icecast -g icecast -m 0750 /var/lib/icecast \\",
      "    && install -d -o root -g root -m 0755 /opt/opscrew-radio-agent",
      "COPY --from=builder --chown=root:root /usr/local/bin/icecast /usr/local/bin/icecast",
      "COPY --from=builder --chown=root:root /usr/local/lib/libigloo* /usr/local/lib/",
      "COPY --from=builder --chown=root:root /usr/local/share/icecast /usr/local/share/icecast",
      "RUN ldconfig",
      "COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh",
      `COPY --from=${pinned("node")} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-radio-agent/node`,
      `COPY --chown=root:root --chmod=0644 ${AGENT} /opt/opscrew-radio-agent/${AGENT}`,
      "WORKDIR /var/lib",
      "USER icecast",
      "EXPOSE 8000",
      "ENTRYPOINT []",
      'CMD ["/usr/bin/env", "-u", "OPSCREW_RADIO_AGENT_TOKEN", "/usr/local/bin/opscrew-entrypoint.sh"]',
    ]);
  });

  describe("the radio agent's file", () => {
    const bytes = readFileSync(new URL(`./files/${AGENT}`, import.meta.url));
    const text = bytes.toString("utf8");

    it("is the pinned build, byte for byte, with LF line ends", () => {
      expect(bytes.includes(0x0d), "the file has a CR: check it out with LF line ends").toBe(false);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(AGENT_SHA256);
    });

    it("is copied into the user's repository as it is", () => {
      expect(run(NEXT_CORE).files[AGENT]).toBe(text);
    });

    it("reads the worker's three entries, and Icecast's public status at `app:8000`", () => {
      expect(text).toContain('need("OPSCREW_RADIOSRV_URL")');
      expect(text).toContain('need("OPSCREW_RADIO_STATION_ID")');
      expect(text).toContain('need("OPSCREW_RADIO_AGENT_TOKEN")');
      expect(text).toContain('"http://app:8000"');
      expect(text).toContain('"/status-json.xsl"');
    });
  });

  it("runs the agent as the worker `agent` from the app's image, with no port and no folder", () => {
    const worker = { name: "agent", command: AGENT_COMMAND, memoryMb: 128 };
    expect(entry.template.workers).toEqual([worker]);
    for (const core of [undefined, NEXT_CORE]) {
      expect(declaredApp(run(core).declared).processes.workers).toEqual([worker]);
    }
    expect(entry.template.ports).toBeUndefined();
    for (const folder of entry.template.storage ?? []) expect(folder.image).toBeUndefined();
    // The worker's command replaces the image's CMD; an ENTRYPOINT would get it as arguments.
    expect(run().files.Dockerfile).toMatch(/^ENTRYPOINT \[\]$/m);
  });

  it("gives the agent its three entries: two settings RadioSrv fills, and its token", () => {
    const generation = run(NEXT_CORE);
    const env = declaredApp(generation.declared).app.env ?? [];
    expect(env.filter((entry) => entry.name.startsWith("OPSCREW_"))).toEqual([
      { name: "OPSCREW_RADIOSRV_URL", secret: false },
      { name: "OPSCREW_RADIO_STATION_ID", secret: false },
      { name: "OPSCREW_RADIO_AGENT_TOKEN", secret: true },
    ]);
    const settings = new Map((entry.template.settings ?? []).map((s) => [s.env ?? s.key, s]));
    expect(settings.get("OPSCREW_RADIOSRV_URL")).toMatchObject({ key: "agent-radiosrv-url" });
    expect(settings.get("OPSCREW_RADIO_STATION_ID")).toMatchObject({ key: "agent-station-id" });
    for (const name of ["OPSCREW_RADIOSRV_URL", "OPSCREW_RADIO_STATION_ID"]) {
      expect(settings.get(name)).toMatchObject({ type: "string", required: true });
      expect(settings.get(name)).not.toHaveProperty("default");
    }
    expect(entry.template.secrets?.find((secret) => secret.source === "agent")).toEqual(
      AGENT_TOKEN,
    );
    expect(generation.agentSecrets).toEqual([
      { env: "OPSCREW_RADIO_AGENT_TOKEN", module: "radiosrv" },
    ]);
  });

  it("generates all three Icecast passwords and emits the expected non-secret settings", () => {
    const generation = run();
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
      OPSCREW_RADIOSRV_URL: "https://dashboard.example.com/m/radiosrv",
      OPSCREW_RADIO_STATION_ID: "00000000-0000-4000-8000-000000000000",
    });
  });

  it("holds no secret in a setting: no default, sample value or variable is one", () => {
    const secretEnvs = (entry.template.secrets ?? []).map((secret) => secret.env);
    for (const setting of entry.template.settings ?? []) {
      if (setting.env === undefined) continue;
      expect(secretEnvs).not.toContain(setting.env);
      if (setting.default !== undefined) {
        expect(findSecretShapes(String(setting.default))).toEqual([]);
      }
    }
    for (const secret of entry.template.secrets ?? []) {
      expect(Object.keys(entry.sampleInputs.settings)).not.toContain(secret.key);
    }
    const generation = run(NEXT_CORE);
    for (const [name, value] of Object.entries(generation.variables)) {
      expect(secretEnvs).not.toContain(name);
      expect(findSecretShapes(String(value))).toEqual([]);
    }
    expect(findSecretShapes(generation.files["opscrew/declared.yaml"] ?? "")).toEqual([]);
  });

  it("passes the core check on the released schema and on 0.2.15's", () => {
    expect(coreCheck(run().declared, CORE_TAG)).toEqual({ ok: true });
    const file = parse(run(NEXT_CORE).files["opscrew/declared.yaml"] ?? "");
    expect(file).toEqual(run(NEXT_CORE).declared);
    expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
  });

  it("opens port 8000 for BUTT and Mixxx only when the member turns it on", () => {
    const setting = entry.template.settings?.find(({ key }) => key === "broadcasting-programs");
    for (const core of [NEXT_CORE, LATEST_CORE] as const) {
      const off = run(core);
      expect(run(core, { "broadcasting-programs": false })).toEqual(off);
      expect(declaredApp(off.declared).app).not.toHaveProperty("publicPorts");

      const on = run(core, { "broadcasting-programs": true });
      const { app } = declaredApp(on.declared);
      expect(app.publicPorts).toEqual([{ port: 8000, protocol: "tcp", purpose: "The encoder" }]);
      expect({ ...app, publicPorts: undefined }).toEqual(declaredApp(off.declared).app);
      expect(on.variables).toEqual(off.variables);
      expect(coreCheck(on.declared, core)).toEqual({ ok: true });
      expect(on.blockers).toEqual([
        expect.objectContaining({ code: "G3", targets: ["portainer"] }),
      ]);
    }
    // What the dashboard shows to enter is what the station has.
    const connect = new Map(setting?.opens?.connect.map(({ label, value }) => [label, value]));
    expect(`/${connect.get("Mountpoint")}`).toBe(mountpoints()[0]?.path);
    expect(connect.get("Password")).toBe("ICECAST_SOURCE_PASSWORD in the vault");
    expect(setting?.opens?.risk).toMatch(
      /unencrypted, and anyone on the internet can try to guess/,
    );
    const guide = readFileSync(join(ROOT, "docs", "radio.md"), "utf8");
    expect(guide.replace(/\s+/g, " ")).toContain(`**${setting?.label}**`);
  });

  it("opens port 8000 for BUTT and Mixxx with what docs/radio.md adds to declared.yaml", () => {
    const guide = readFileSync(join(ROOT, "docs", "radio.md"), "utf8");
    const part = guide.split("\n## Sending a stream to Icecast\n")[1]?.split("\n## ")[0] ?? "";
    const added = parse(/```yaml\n([^`]+)```/.exec(part)?.[1] ?? "");
    expect(added).toEqual({
      app: { publicPorts: [{ port: 8000, protocol: "tcp", purpose: "The encoder" }] },
    });
    for (const core of [NEXT_CORE, LATEST_CORE] as const) {
      const declared = declaredApp(run(core).declared);
      expect(declared.app).toMatchObject({ port: 8000 });
      expect(declared.app).not.toHaveProperty("publicPorts");
      const app = { ...declared.app, ...added.app };
      expect(coreCheck({ ...declared, app }, core)).toEqual({ ok: true });
    }
    // What the guide says to type into the program.
    expect(entry.template.secrets?.map((secret) => secret.env)).toContain(
      "ICECAST_SOURCE_PASSWORD",
    );
    expect(part).toContain("`ICECAST_SOURCE_PASSWORD`");
    expect(part).toContain("`radio.mp3`");
  });

  describe("the generated icecast.xml", () => {
    it("is XML-escaped, never printed, and checked by xmllint before Icecast starts", () => {
      const { stdout, calls, xml } = startEntrypoint();
      for (const secret of Object.values(SECRETS)) expect(stdout).not.toContain(secret);
      expect(xml).toContain("<location>A &amp; B &lt;Studio&gt;</location>");
      expect(xml).toContain(
        `<source-password>${xmlEscape(SECRETS.ICECAST_SOURCE_PASSWORD)}</source-password>`,
      );
      expect(xml).toContain(
        `<relay-password>${xmlEscape(SECRETS.ICECAST_RELAY_PASSWORD)}</relay-password>`,
      );
      expect(xml).toContain(
        `<admin-password>${xmlEscape(SECRETS.ICECAST_ADMIN_PASSWORD)}</admin-password>`,
      );
      expect(xml).not.toContain("yp-directory");
      expect(calls).toContain("xmllint --noout ");
      expect(calls).toContain("icecast -c ");
    }, 30_000);

    it("declares each of the RadioSrv block's mountpoints, with its bitrate", () => {
      const { xml } = startEntrypoint();
      const declared = [
        ...xml.matchAll(
          /<mount type="normal">\s*<mount-name>([^<]*)<\/mount-name>\s*<bitrate>(\d+)<\/bitrate>\s*<\/mount>/g,
        ),
      ].map((match) => ({ path: match[1], bitrateKbps: Number(match[2]) }));
      expect(declared).toEqual(
        mountpoints().map(({ path, bitrateKbps }) => ({ path, bitrateKbps })),
      );
      // `<mount ` or `<mount>`, not `<mount-name>`.
      expect(xml.match(/<mount[ >]/g)).toHaveLength(mountpoints().length);
    }, 30_000);

    it("listens publicly on 8000 first, so each mount's listenurl names the public port", () => {
      const { xml } = startEntrypoint();
      const sockets = [...xml.matchAll(/<listen-socket>([\s\S]*?)<\/listen-socket>/g)].map(
        (match) => match[1]?.replace(/\s+/g, ""),
      );
      expect(sockets).toEqual([
        "<port>8000</port>",
        "<port>8001</port><bind-address>127.0.0.1</bind-address>",
      ]);
    }, 30_000);

    it("refuses /admin/ and SHOUTcast's /admin.cgi on the public port, except the encoders' metadata update", () => {
      const { xml } = startEntrypoint();
      const resources = [...xml.matchAll(/<(?:resource|alias) [^>]*\/>/g)].map((m) => m[0]);
      expect(resources).toEqual([
        '<resource source="/admin.cgi" port="8000" destination="/opscrew-admin-refused/admin.cgi"/>',
        '<resource source="/admin/metadata" port="8000"/>',
        '<resource source="/admin/" prefixmatch="true" port="8000" destination="/opscrew-admin-refused/"/>',
        '<alias source="/" destination="/status.xsl"/>',
      ]);
    }, 30_000);

    it("sends the error log to the container's output and keeps the access log in its file", () => {
      const { xml } = startEntrypoint();
      expect(xml).toContain("<accesslog>access.log</accesslog>");
      expect(xml).toContain("<errorlog>-</errorlog>");
      // Warnings only: info lines name sources' and listeners' IP addresses.
      expect(xml).toContain("<loglevel>2</loglevel>");
      expect(xml).toMatch(/<logdir>[^<]+\/logs<\/logdir>/);
    }, 30_000);

    it("includes Xiph's YP block only when the public directory is turned on", () => {
      const { xml } = startEntrypoint({ ICECAST_PUBLIC_DIRECTORY: "true" });
      expect(xml).toContain('<yp-directory url="https://dir.xiph.org/cgi-bin/yp-cgi">');
    }, 30_000);

    it("refuses to start without a required password, printing none", () => {
      expect(() => startEntrypoint({ ICECAST_ADMIN_PASSWORD: undefined })).toThrow(
        /ICECAST_ADMIN_PASSWORD must be set/,
      );
    }, 30_000);
  });
});
