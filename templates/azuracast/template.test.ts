import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type CatalogEntry,
  declaredApp,
  findSecretShapes,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { CORE_TAG, coreCheck, NEXT_CORE } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };

/**
 * AzuraCast's official image at the 0.24.1 tag, by its index digest (linux/amd64 and linux/arm64),
 * and the Node binary the radio agent runs on.
 */
const PINS = {
  app: {
    repository: "ghcr.io/azuracast/azuracast",
    tag: "0.24.1",
    digest: "sha256:ed517bef827c9f074370d48f61d1cbba5bb05f40dd04b46b031ec107443583a2",
  },
  // The same pin as the Icecast templates' Node binary.
  node: {
    repository: "docker.io/library/node",
    tag: "26.14.0-trixie-slim",
    digest: "sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389",
  },
} as const;

const pinned = (name: keyof typeof PINS) => `${PINS[name].repository}@${PINS[name].digest}`;

/**
 * The SHA-256 of the radio agent's file as committed here, LF line ends: the dashboard's build of
 * the agent that reads AzuraCast (its `build.test.ts` pins the same hash), copied byte for byte. A
 * new build is a new copy of the file and a new pin.
 */
const AGENT_SHA256 = "6fa7133f67697bd2edcfd2bc2cc1fa9d7900b2c5a9ae6a0f40fae4196cb6d8d0";
const AGENT = "opscrew-radio-agent.mjs";
const AGENT_COMMAND = `/opt/opscrew-radio-agent/node /opt/opscrew-radio-agent/${AGENT}`;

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/azuracast"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the AzuraCast template");
  entry = found;
});

describe("the AzuraCast template", () => {
  it("validates as a radio template, not offered until it's checked on a real server", () => {
    expect(entry.template.id).toBe("azuracast");
    expect(entry.template.name).toBe("AzuraCast");
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("radio");
    expect(entry.template.version).toBe("0.24.1");
    // AzuraCast's licence, and the Node binary's the radio agent runs on.
    expect(entry.template.upstream.licence).toBe("AGPL-3.0-or-later AND MIT");
    // AzuraCast's own recommendation: the library is on the disk once, never in a snapshot.
    expect(entry.template.resources).toEqual({
      memoryMb: { minimum: 2048, recommended: 4096 },
      diskGb: 40,
    });
  });

  it("carries the radio module's block: the default mount only, at AzuraCast's default bitrate", () => {
    expect(entry.template.web?.streaming).toBe(true);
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

  it("offers no rollback, which AzuraCast's database migrations don't allow, and no module action", () => {
    expect(entry.template.actions).toEqual(["deploy", "upgrade", "logs", "restore", "destroy"]);
    expect(entry.template.actions.filter((action) => action.includes("."))).toEqual([]);
  });

  it("pins AzuraCast's official image and the agent's Node binary by their index digests", () => {
    expect(entry.template.images).toEqual(PINS);
    expect(run(NEXT_CORE).pins).toEqual(PINS);
  });

  it("runs AzuraCast's own start from `/var`, with the agent's token dropped before `my_init`", () => {
    const generation = run(NEXT_CORE);
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${pinned("app")}`,
      "RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \\",
      "    && rm -rf /var/lib/apt/lists/* \\",
      "    && install -d -o root -g root -m 0755 /opt/opscrew-radio-agent",
      `COPY --from=${pinned("node")} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-radio-agent/node`,
      `COPY --chown=root:root --chmod=0644 ${AGENT} /opt/opscrew-radio-agent/${AGENT}`,
      "COPY --chown=root:root --chmod=0644 opscrew-events.php /var/azuracast/www/plugins/opscrew/events.php",
      "COPY --chown=root:root --chmod=0644 opscrew-first-administrator.php /var/azuracast/www/plugins/opscrew/",
      // Behind the database's setup and before nginx, and only when it could be put there.
      "RUN chmod 0755 /var/azuracast/www/plugins/opscrew \\",
      "    && sed -i '/^azuracast_cli azuracast:setup --init || exit 1$/a azuracast_cli opscrew:first-administrator || exit 1' /usr/local/bin/app_startup \\",
      `    && [ "$(grep -c '^azuracast_cli opscrew:first-administrator || exit 1$' /usr/local/bin/app_startup)" = 1 ]`,
      "ENV OPSCREW_RADIO_STACK=azuracast",
      "WORKDIR /var",
      // The image's own `tini -- my_init --no-main-command`, under `env -u`: `my_init` writes
      // every variable it gets into `/container.env`.
      "ENTRYPOINT []",
      'CMD ["/usr/bin/env", "-u", "OPSCREW_RADIO_AGENT_TOKEN", "tini", "--", "/usr/local/bin/my_init", "--no-main-command"]',
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-events.php",
      "opscrew-first-administrator.php",
      AGENT,
      "opscrew/declared.yaml",
    ]);
    expect(entry.template.companions).toBeUndefined();
  });

  it("gets back only the capabilities AzuraCast needs, from core 0.2.15", () => {
    // Each was left out alone in a real container (template.yaml).
    const capAdd = ["CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE", "KILL"];
    expect(entry.template.app).toEqual({ capAdd });
    expect(declaredApp(run(NEXT_CORE).declared).app.capAdd).toEqual(capAdd);
    expect(declaredApp(run().declared).app).not.toHaveProperty("capAdd");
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

    it("reads the worker's three entries, and with the stack set, AzuraCast's now playing at `app`", () => {
      expect(text).toContain('need("OPSCREW_RADIOSRV_URL")');
      expect(text).toContain('need("OPSCREW_RADIO_STATION_ID")');
      expect(text).toContain('need("OPSCREW_RADIO_AGENT_TOKEN")');
      expect(text).toContain("OPSCREW_RADIO_STACK");
      expect(text).toContain('url: "http://app"');
      expect(text).toContain('"/api/nowplaying"');
      expect(text).toMatch(/\/listen\/\$\{encodeURIComponent\(shortcode\)\}/);
      expect(text).not.toContain("/api/nowplaying/1");
      // Where listeners reach a mount through the web port, beside the mount's own path.
      expect(text).toMatch(/publicPath: `\$\{listen\}\$\{mount\.path\}`/);
    });
  });

  it("runs the agent as the worker `agent` from the app's image, with no port and no folder of its own", () => {
    const worker = { name: "agent", command: AGENT_COMMAND, memoryMb: 128 };
    expect(entry.template.workers).toEqual([worker]);
    for (const core of [undefined, NEXT_CORE]) {
      expect(declaredApp(run(core).declared).processes.workers).toEqual([worker]);
    }
    for (const folder of entry.template.storage ?? []) expect(folder.image).toBeUndefined();
  });

  it("gives the agent its three entries: two settings the dashboard fills, and its token", () => {
    const generation = run(NEXT_CORE);
    const env = declaredApp(generation.declared).app.env ?? [];
    expect(env.filter((entry) => entry.name.startsWith("OPSCREW_"))).toEqual([
      { name: "OPSCREW_RADIOSRV_URL", secret: false },
      { name: "OPSCREW_RADIO_STATION_ID", secret: false },
      { name: "OPSCREW_RADIO_AGENT_TOKEN", secret: true },
    ]);
    const settings = new Map((entry.template.settings ?? []).map((s) => [s.env, s]));
    expect([...settings.keys()]).toEqual([
      "OPSCREW_RADIOSRV_URL",
      "OPSCREW_RADIO_STATION_ID",
      "AZURACAST_ADMIN_EMAIL",
    ]);
    expect(settings.get("OPSCREW_RADIOSRV_URL")).toMatchObject({ key: "agent-radiosrv-url" });
    expect(settings.get("OPSCREW_RADIO_STATION_ID")).toMatchObject({ key: "agent-station-id" });
    for (const env of ["OPSCREW_RADIOSRV_URL", "OPSCREW_RADIO_STATION_ID"]) {
      const setting = settings.get(env);
      expect(setting).toMatchObject({ type: "string", required: true });
      expect(setting).not.toHaveProperty("default");
    }
    expect(entry.template.secrets?.find((secret) => secret.source === "agent")).toEqual({
      key: "agent-token",
      label:
        "A token of one of the project's agents, from the OpsCrew dashboard, which the radio agent reports with",
      env: "OPSCREW_RADIO_AGENT_TOKEN",
      source: "agent",
      module: "radiosrv",
    });
    expect(generation.agentSecrets).toEqual([
      { env: "OPSCREW_RADIO_AGENT_TOKEN", module: "radiosrv" },
    ]);
    expect(generation.variables).toEqual({
      AZURACAST_ADMIN_EMAIL: "admin@example.com",
      OPSCREW_RADIOSRV_URL: "https://dashboard.example.com/m/radiosrv",
      OPSCREW_RADIO_STATION_ID: "00000000-0000-4000-8000-000000000000",
    });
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
      expect(declaredApp(generation.declared).app).toMatchObject({
        port: 80,
        healthPath: "/api/status",
        memoryMb: 4096,
      });
      // No live DJ (8005), SFTP (2022) or HTTPS (443) port: a DJ-only mount never sits idle in
      // the block, and the edge ends TLS.
      expect(declaredApp(generation.declared).app.publicPorts).toEqual([
        { port: 8000, protocol: "tcp", purpose: expect.any(String) },
      ]);
    });

    it("keeps AzuraCast's four data folders and none of its installer caches", () => {
      expect(entry.template.storage?.map((folder) => folder.path)).toEqual(KEPT);
      expect(declaredApp(generation.declared).storage).toEqual({
        volumes: ["stations", "mysql", "uploads", "backups"].map((name, i) => ({
          name,
          dir: KEPT[i]?.slice("/var/".length),
          purpose: expect.any(String),
        })),
      });
      // From core 0.2.18: no copy of the music, MariaDB's files only while AzuraCast is stopped.
      expect(declaredApp(run("0.2.18").declared).storage).toMatchObject({
        volumes: [
          { name: "stations", snapshot: "none" },
          { name: "mysql", snapshot: "stopped" },
          { name: "uploads", snapshot: "live" },
          { name: "backups", snapshot: "live" },
        ],
      });
    });

    it("writes a declared app that fits the core's 0.2.15 schema", () => {
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file).toEqual(generation.declared);
      expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
    });
  });

  it("gives a new version 300 seconds to answer from core 0.2.18, and fits its schema", () => {
    const { declared } = run("0.2.18");
    expect(declaredApp(declared).app).toMatchObject({ healthTimeoutSeconds: 300, streaming: true });
    expect(coreCheck(declared, "0.2.18")).toEqual({ ok: true });
    expect(declaredApp(run(NEXT_CORE).declared).app).not.toHaveProperty("healthTimeoutSeconds");
  });

  it("reports G3, G4 and G8 without a core version, as every template that needs 0.2.15 does", () => {
    const generation = run();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G3", "G4", "G8"]);
    expect(coreCheck(generation.declared, CORE_TAG)).toEqual({ ok: true });
  });

  it("makes the first administrator with a generated password, so its setup page is never open", () => {
    const generation = run(NEXT_CORE);
    expect(entry.template.settings?.find((s) => s.env === "AZURACAST_ADMIN_EMAIL")).toMatchObject({
      type: "email",
      fill: "email",
      required: true,
    });
    expect(generation.generatedSecrets).toContain("AZURACAST_ADMIN_PASSWORD");
    const command = generation.files["opscrew-first-administrator.php"] ?? "";
    // Only without an account, and never one with an empty password.
    expect(command).toContain("getRepository(User::class)->count([]) > 0");
    expect(command).toContain("if ($email === '' || $password === '')");
    // Its two variables are the ones the template gives the app.
    const read = [...command.matchAll(/getenv\('(\w+)'\)/g)].map((found) => found[1]);
    const given = declaredApp(generation.declared).app.env?.map((entry) => entry.name);
    expect(read).toEqual(["AZURACAST_ADMIN_EMAIL", "AZURACAST_ADMIN_PASSWORD"]);
    expect(given).toEqual(expect.arrayContaining(read));
  });

  it("generates both MariaDB passwords, so the bundled database starts and prints none", () => {
    const generation = run(NEXT_CORE);
    expect(generation.generatedSecrets).toEqual([
      "AZURACAST_ADMIN_PASSWORD",
      "MYSQL_PASSWORD",
      "MYSQL_ROOT_PASSWORD",
    ]);
    expect(
      declaredApp(generation.declared).app.env?.filter((entry) => entry.name.startsWith("MYSQL_")),
    ).toEqual([
      { name: "MYSQL_PASSWORD", secret: true },
      { name: "MYSQL_ROOT_PASSWORD", secret: true },
    ]);
    expect(findSecretShapes(generation.files["opscrew/declared.yaml"] ?? "")).toEqual([]);
  });
});
