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

/** The images the template pins, by their index digests. */
const PINS = {
  app: {
    repository: "docker.io/stalwartlabs/stalwart",
    tag: "v1.2.4",
    digest: "sha256:df7bab393cf4cf35c66358cec777d8329049b523ec0a3846f79741f9136b4518",
  },
  // The same pin as the game templates' and the DNS node's Node binary.
  node: {
    repository: "docker.io/library/node",
    tag: "26.14.0-trixie-slim",
    digest: "sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389",
  },
} as const;

const pinned = (name: keyof typeof PINS) => `${PINS[name].repository}@${PINS[name].digest}`;

/**
 * The SHA-256 of the mail agent's file as committed here, LF line ends: MailSrv's build of the
 * agent, copied byte for byte. A new build is a new copy of the file and a new pin.
 */
const AGENT_SHA256 = "fb862c7cdcfd045b5085d6dd0b35a68631a77e5c4de4de1e0e60c761983bbbce";
const AGENT = "opscrew-mail-agent.mjs";
const AGENT_COMMAND = `/opt/opscrew-mail-agent/node /opt/opscrew-mail-agent/${AGENT}`;

/** The agent's token: a reference the vault fills with a token of the project's agents. */
const AGENT_TOKEN = {
  key: "agent-token",
  label:
    "A token of one of the project's agents, from the OpsCrew dashboard, which the mail agent reports with",
  env: "OPSCREW_MAIL_AGENT_TOKEN",
  source: "agent",
  module: "mailsrv",
};

/** The first administrator's password: generated, and read by the first setup only. */
const ADMIN_PASSWORD = {
  key: "admin-password",
  label: "Password of the first administrator, admin@<your mail domain>",
  env: "STALWART_ADMIN_PASSWORD",
  source: "generated",
};

/** The exporter's password: generated, then read by Stalwart and the agent from the environment. */
const METRICS_PASSWORD = {
  key: "metrics-password",
  label:
    "The password of Stalwart's Prometheus exporter, which the mail agent reads Stalwart's figures with",
  env: "OPSCREW_MAIL_METRICS_PASS",
  source: "generated",
};

/** The read key: optional, made by the member in Stalwart's WebUI and added to the vault. */
const READ_KEY = {
  key: "stalwart-key",
  label:
    "A read-only Stalwart API key, which the mail agent reads the DKIM keys and the queued messages with (optional)",
  env: "OPSCREW_MAIL_STALWART_KEY",
  source: "user",
  optional: true,
};

/** The Dockerfile's command: Stalwart, without the first password, the agent's token and the read key. */
const CMD =
  'CMD ["/bin/sh", "-c", "unset STALWART_ADMIN_PASSWORD OPSCREW_MAIL_AGENT_TOKEN OPSCREW_MAIL_STALWART_KEY; exec /usr/local/bin/stalwart --config /etc/stalwart/config.json"]';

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/stalwart"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Stalwart template");
  entry = found;
});

describe("the Stalwart template", () => {
  it("validates as the catalog's only template here", () => {
    expect(entry.template.id).toBe("stalwart");
    // Offered again with OpsCrew 0.2.18 (opscrew-hub/templates#67).
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("mail");
  });

  it("pins Stalwart and the official Node image by their index digests", () => {
    expect(entry.template.images).toEqual(PINS);
    expect(run().pins).toEqual(PINS);
  });

  it("runs Stalwart 1.2.4, the first release the WebUI it fetches (2.2.0) loads on", () => {
    expect(entry.template.version).toBe("1.2.4");
    expect(PINS.app.tag).toBe(`v${entry.template.version}`);
    expect(entry.template.releaseNotes).toBe(
      "https://github.com/stalwartlabs/stalwart/releases/tag/v1.2.4",
    );
    // An existing server adds the default roles' new permissions itself (the release's notes).
    expect(entry.template.upgradeNote).toContain("STALWART_UPDATE_ROLE_PERMISSIONS=true");
  });

  it("builds Stalwart's image with the agent and its Node binary, both owned by root and read-only", () => {
    const lines = (run().files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${pinned("app")}`,
      "ENV CONFIG_PATH=/var/lib/stalwart/config.json",
      "USER root",
      "RUN apt-get update \\",
      "    && apt-get install -y --no-install-recommends libatomic1 \\",
      "    && rm -rf /var/lib/apt/lists/* \\",
      "    && install -d -o root -g root -m 0755 /opt/opscrew-mail-agent \\",
      // OpsCrew drops every capability, and the kernel runs no file that asks for one there.
      "    && setcap -r /usr/local/bin/stalwart \\",
      '    && test -z "$(getcap /usr/local/bin/stalwart)"',
      `COPY --from=${pinned("node")} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-mail-agent/node`,
      `COPY --chown=root:root --chmod=0644 ${AGENT} /opt/opscrew-mail-agent/${AGENT}`,
      "COPY --chown=root:root --chmod=0644 opscrew-setup.mjs /opt/opscrew-mail-agent/opscrew-setup.mjs",
      "USER stalwart",
      "ENTRYPOINT []",
      CMD,
      "WORKDIR /var/lib",
    ]);
    expect(Object.keys(run().files).sort()).toEqual([
      "Dockerfile",
      AGENT,
      "opscrew-setup.mjs",
      "opscrew/declared.yaml",
    ]);
  });

  describe("the release command", () => {
    const setup = readFileSync(new URL("./files/opscrew-setup.mjs", import.meta.url), "utf8");

    it("does the first setup, one release at a time", () => {
      expect(declaredApp(run().declared).app.releaseCommand).toBe(
        "flock /var/lib/stalwart/.opscrew-setup.lock /opt/opscrew-mail-agent/node /opt/opscrew-mail-agent/opscrew-setup.mjs",
      );
    });

    // containers.sh, run by hand, proves both with OpsCrew's proxies in front.
    it("listens on 127.0.0.1 and takes the visitor's address behind two proxies", () => {
      expect(setup).toContain('STALWART_RECOVERY_MODE_BIND: "127.0.0.1"');
      expect(setup).toContain("const PROXIES = 2;");
      expect(setup).toContain('clientIpSource: "xForwardedFor",\n    forwardedHops: PROXIES,');
    });
  });

  describe("the mail agent's file", () => {
    const bytes = readFileSync(new URL(`./files/${AGENT}`, import.meta.url));
    const text = bytes.toString("utf8");

    it("is the pinned build, byte for byte, with LF line ends", () => {
      expect(bytes.includes(0x0d), "the file has a CR: check it out with LF line ends").toBe(false);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(AGENT_SHA256);
    });

    it("is copied into the user's repository as it is", () => {
      expect(run(NEXT_CORE).files[AGENT]).toBe(text);
    });

    it("reads the settings the worker gets, Stalwart's hostname, and Stalwart at `app` by default", () => {
      expect(text).toContain('const ENV_PREFIX = "OPSCREW_MAIL";');
      expect(text).toContain('need("OPSCREW_MAILSRV_URL")');
      expect(text).toMatch(/need\(`\$\{ENV_PREFIX\}_SERVER_ID`\)/);
      expect(text).toMatch(/need\(`\$\{ENV_PREFIX\}_AGENT_TOKEN`\)/);
      expect(text).toContain("env.STALWART_HOSTNAME?.trim()");
      expect(text).toContain('"http://app:8080"');
    });
  });

  describe("the mail agent's citation", () => {
    const yaml = readFileSync(new URL("./template.yaml", import.meta.url), "utf8");
    const block = yaml.slice(
      yaml.indexOf("# [agent]     files/"),
      yaml.indexOf("# [core-workers]"),
    );
    const comments = block
      .split(/\r?\n/)
      .map((line) => line.replace(/^#\s*/, ""))
      .join(" ");

    it("names what the agent reads, the read key, and that it only reads", () => {
      expect(block.length).toBeGreaterThan(0);
      for (const figure of [
        "last 24 hours' traffic",
        "account count",
        "DKIM public keys",
        "deferred queue",
        "OPSCREW_MAIL_STALWART_KEY",
        "only reads",
      ]) {
        expect(comments).toContain(figure);
      }
    });

    it("names no dashboard module in its prose", () => {
      expect(comments.replaceAll("OPSCREW_MAILSRV_URL", "").toLowerCase()).not.toContain(
        AGENT_TOKEN.module,
      );
    });
  });

  describe("how Stalwart's log reaches the container's output", () => {
    const yaml = readFileSync(new URL("./template.yaml", import.meta.url), "utf8");
    // The comments' text as one line, so a fact may wrap across comment lines.
    const comments = yaml
      .split(/\r?\n/)
      .filter((line) => line.startsWith("#"))
      .map((line) => line.replace(/^#\s*/, ""))
      .join(" ");
    const source = "https://github.com/stalwartlabs/stalwart/blob/v1.2.4/crates";

    it("cites, at the pinned tag, why no file of the template sets the tracer", () => {
      // config.json is only the data store's connection; tracers live in the store.
      expect(comments).toContain(`${source}/store/src/registry/local.rs#L91-L128`);
      expect(comments).toContain(`${source}/common/src/config/telemetry.rs#L331-L399`);
      expect(comments).toContain("no environment variable sets one");
      // The setup writes it, a Log file with ANSI on by default.
      expect(comments).toContain(`${source}/jmap/src/registry/mapping/bootstrap.rs#L740-L761`);
      expect(comments).toContain("Screen 4");
      expect(comments).toContain("https://stalw.art/docs/install/platform/docker/");
      // A normal start adds the same Log tracer only when the store has none.
      expect(comments).toContain(`${source}/common/src/manager/defaults.rs#L540-L552`);
    });

    it("gives the Console tracer's settings, which the setup makes", () => {
      expect(comments).toContain(
        '{"@type":"Stdout","level":"info","ansi":false,"multiline":false}',
      );
    });

    it("keeps the default file tracer writing nothing, outside the data folder", () => {
      // Rotation never deletes old files, so the data folder would grow without limit.
      expect(comments).toContain(`${source}/common/src/telemetry/tracers/log.rs#L170-L200`);
      expect(comments).toContain("grow without limit");
      // The image never makes the Log tracer's folder, and sets nothing that competes with the
      // stored tracer: a member's settings stay as they are.
      const dockerfile = run().files.Dockerfile ?? "";
      const instructions = dockerfile.split("\n").filter((line) => !line.startsWith("#"));
      expect(instructions.join("\n")).not.toContain("/var/log");
      expect(instructions.join("\n")).not.toMatch(/\b(?:STALWART_RECOVERY\w*|LOG)[= ]/);
      expect(dockerfile).toContain("template.yaml's [log]");
    });
  });

  describe("the Prometheus exporter's credential", () => {
    const yaml = readFileSync(new URL("./template.yaml", import.meta.url), "utf8");
    const comments = yaml
      .split(/\r?\n/)
      .filter((line) => line.startsWith("#"))
      .map((line) => line.replace(/^#\s*/, ""))
      .join(" ");
    const source = "https://github.com/stalwartlabs/stalwart/blob/v1.2.4/crates";
    const agent = readFileSync(new URL(`./files/${AGENT}`, import.meta.url), "utf8");

    it("uses the variables the pinned agent already reads", () => {
      expect(agent).toMatch(/env\[`\$\{ENV_PREFIX\}_METRICS_USER`\]/);
      expect(agent).toMatch(/env\[`\$\{ENV_PREFIX\}_METRICS_PASS`\]/);
    });

    it("reaches only Stalwart and the worker `agent`", () => {
      // Workers read the app's variables; companions only those they name, and there are none.
      expect(entry.template.companions).toBeUndefined();
      expect(entry.template.services).toBeUndefined();
      expect(entry.template.workers?.map((worker) => worker.name)).toEqual(["agent"]);
      // Stalwart reads the password from its own environment, so its command keeps it.
      const cmd = (run().files.Dockerfile ?? "").split("\n").find((line) => line.startsWith("CMD"));
      expect(cmd).toMatch(/unset .*OPSCREW_MAIL_AGENT_TOKEN/);
      expect(cmd).not.toContain("METRICS");
    });

    it("cites, at the pinned tag, where Stalwart reads the user name and the password", () => {
      expect(comments).toContain(`${source}/registry/src/schema/structs.rs#L4686-L4753`);
      expect(comments).toContain(`${source}/registry/src/schema/structs.rs#L6103-L6108`);
      expect(comments).toContain(`${source}/common/src/config/telemetry.rs#L167-L190`);
      expect(comments).toContain(`${source}/registry/src/utils/secret.rs#L153-L163`);
      expect(comments).toContain(`${source}/store/src/registry/local.rs#L54-L81`);
    });

    it("is turned on by the first setup, and says where to change it", () => {
      expect(comments).toContain("Settings > Telemetry > Metrics > Prometheus");
      expect(comments).toMatch(/user name `opscrew`/);
      expect(comments).toMatch(/environment variable named OPSCREW_MAIL_METRICS_PASS/);
    });

    it("names no dashboard module in its new text", () => {
      const block = yaml.slice(yaml.indexOf("# [metrics]"), yaml.indexOf("# The mail agent and"));
      expect(block.length).toBeGreaterThan(0);
      const labels = [
        METRICS_PASSWORD.label,
        ...(entry.template.settings ?? []).map((s) => s.label),
      ];
      for (const text of [block, ...labels.filter((l) => /exporter/i.test(l))]) {
        expect(text.toLowerCase()).not.toContain(AGENT_TOKEN.module);
      }
    });
  });

  describe("the optional read key", () => {
    const yaml = readFileSync(new URL("./template.yaml", import.meta.url), "utf8");
    const block = yaml.slice(yaml.indexOf("# [read-key]"), yaml.indexOf("# The mail agent and"));
    const comments = block
      .split(/\r?\n/)
      .map((line) => line.replace(/^#\s*/, ""))
      .join(" ");
    const agent = readFileSync(new URL(`./files/${AGENT}`, import.meta.url), "utf8");

    it("is a secret the member may leave empty, declared optional", () => {
      expect(entry.template.secrets?.find((s) => s.env === READ_KEY.env)).toEqual(READ_KEY);
      expect(declaredApp(run(NEXT_CORE).declared).app.env).toContainEqual({
        name: READ_KEY.env,
        secret: true,
        optional: true,
      });
      // The member gives it: it is neither generated nor an agent's token.
      expect(run().generatedSecrets).not.toContain(READ_KEY.env);
      expect(run().agentSecrets?.map((a) => a.env)).not.toContain(READ_KEY.env);
    });

    it("never reaches Stalwart: the command drops it with the agent's token", () => {
      const lines = (run().files.Dockerfile ?? "").split("\n");
      expect(lines.filter((line) => line.startsWith("CMD"))).toEqual([CMD]);
    });

    it("says what the key holds, where the member makes it and that a wider key is refused", () => {
      expect(block.length).toBeGreaterThan(0);
      expect(comments).toContain("https://stalw.art/docs/auth/authentication/api-key/");
      expect(comments).toContain("Account > Credentials > API Keys");
      expect(comments).toContain("`Replace`");
      for (const permission of [
        "authenticate",
        "sysDkimSignatureGet",
        "sysDkimSignatureQuery",
        "sysQueuedMessageGet",
        "sysQueuedMessageQuery",
      ]) {
        expect(comments).toContain(`\`${permission}\``);
      }
      expect(comments).toContain("`allowedIps`");
      expect(comments).toContain("`sysAccountGet`");
      expect(comments).toMatch(/refuses the key/);
      expect(comments).toMatch(/never asks for the administrator's password/);
    });

    it("is read by the pinned agent, which first tries the read the key must not allow", () => {
      expect(agent).toMatch(/env\[`\$\{ENV_PREFIX\}_STALWART_KEY`\]/);
      expect(agent).toContain('"x:Account/get"');
      expect(comments).toMatch(/The agent pinned here reads it \[agent\]/);
      expect(comments).not.toMatch(/doesn't read it yet/);
    });

    it("names no dashboard module in its text", () => {
      for (const text of [block, READ_KEY.label]) {
        expect(text.toLowerCase()).not.toContain(AGENT_TOKEN.module);
      }
    });
  });

  it("runs the agent as the worker `agent` from the app's image, with no port and no folder", () => {
    expect(entry.template.workers).toEqual([
      { name: "agent", command: AGENT_COMMAND, memoryMb: 128 },
    ]);
    for (const core of [undefined, NEXT_CORE]) {
      expect(declaredApp(run(core).declared).processes.workers).toEqual([
        { name: "agent", command: AGENT_COMMAND, memoryMb: 128 },
      ]);
    }
    // The ports and the kept folder are the app's: none names another image.
    for (const port of entry.template.ports ?? []) expect(port.image).toBeUndefined();
    for (const folder of entry.template.storage ?? []) expect(folder.image).toBeUndefined();
    // The worker's command replaces the image's CMD, not its ENTRYPOINT.
    expect(run().files.Dockerfile).toMatch(/^ENTRYPOINT \[\]$/m);
  });

  it("gives the app nine entries: five settings, one taken from the hostname, the first password, the agent's token, the exporter's password and the optional read key", () => {
    const generation = run(NEXT_CORE);
    expect(declaredApp(generation.declared).app.env).toEqual([
      { name: "STALWART_HOSTNAME", secret: false },
      { name: "OPSCREW_MAILSRV_URL", secret: false },
      { name: "OPSCREW_MAIL_SERVER_ID", secret: false },
      { name: "OPSCREW_MAIL_DOMAIN", secret: false },
      { name: "OPSCREW_MAIL_METRICS_USER", secret: false },
      { name: "STALWART_ADMIN_PASSWORD", secret: true },
      { name: "OPSCREW_MAIL_AGENT_TOKEN", secret: true },
      { name: "OPSCREW_MAIL_METRICS_PASS", secret: true },
      { name: "OPSCREW_MAIL_STALWART_KEY", secret: true, optional: true },
    ]);
    expect(generation.variables).toEqual({
      STALWART_HOSTNAME: "mail.example.com",
      OPSCREW_MAILSRV_URL: "https://dashboard.example.com/m/mailsrv",
      OPSCREW_MAIL_SERVER_ID: "00000000-0000-4000-8000-000000000000",
      OPSCREW_MAIL_DOMAIN: "example.com",
      OPSCREW_MAIL_METRICS_USER: "opscrew",
    });
    const settings = new Map((entry.template.settings ?? []).map((s) => [s.env, s]));
    // The hostname is the template's own setting, filled from the domain: the member types no
    // second one for the agent.
    expect(settings.get("STALWART_HOSTNAME")).toMatchObject({ type: "hostname", fill: "domain" });
    expect(settings.get("OPSCREW_MAIL_DOMAIN")).toMatchObject({ type: "hostname", required: true });
    for (const env of ["OPSCREW_MAILSRV_URL", "OPSCREW_MAIL_SERVER_ID"]) {
      expect(settings.get(env)).toMatchObject({ type: "string", required: true });
      expect(settings.get(env)).not.toHaveProperty("default");
    }
    expect(settings.get("OPSCREW_MAIL_METRICS_USER")).toMatchObject({
      key: "metrics-user",
      type: "string",
      default: "opscrew",
      required: true,
    });
    expect(entry.template.secrets).toEqual([
      ADMIN_PASSWORD,
      AGENT_TOKEN,
      METRICS_PASSWORD,
      READ_KEY,
    ]);
    expect(generation.agentSecrets).toEqual([
      { env: "OPSCREW_MAIL_AGENT_TOKEN", module: "mailsrv" },
    ]);
    expect(generation.generatedSecrets).toEqual([
      "OPSCREW_MAIL_METRICS_PASS",
      "STALWART_ADMIN_PASSWORD",
    ]);
  });

  it("holds no secret in a setting: no default, sample value or variable is one", () => {
    const secretEnvs = (entry.template.secrets ?? []).map((secret) => secret.env);
    const secretKeys = (entry.template.secrets ?? []).map((secret) => secret.key);
    for (const setting of entry.template.settings ?? []) {
      expect(secretEnvs).not.toContain(setting.env);
      if (setting.default !== undefined) {
        expect(findSecretShapes(String(setting.default))).toEqual([]);
      }
    }
    expect(secretKeys).toEqual([
      ADMIN_PASSWORD.key,
      AGENT_TOKEN.key,
      METRICS_PASSWORD.key,
      READ_KEY.key,
    ]);
    for (const key of secretKeys) {
      expect(Object.keys(entry.sampleInputs.settings)).not.toContain(key);
    }
    const generation = run(NEXT_CORE);
    for (const [name, value] of Object.entries(generation.variables)) {
      expect(secretEnvs).not.toContain(name);
      expect(findSecretShapes(String(value))).toEqual([]);
    }
    expect(findSecretShapes(generation.files["opscrew/declared.yaml"] ?? "")).toEqual([]);
  });

  it("serves the plain HTTP listener behind the edge and keeps the data folder", () => {
    const generation = run();
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8080,
      healthPath: "/healthz/live",
      memoryMb: 2048,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /var/lib");
    // Its RocksDB is only copied whole while Stalwart is stopped ([backup]), from core 0.2.18.
    // The same Docker volume for every core, so a server that is already deployed keeps its mail.
    const files = { dir: "stalwart" };
    expect(declaredApp(run(NEXT_CORE).declared).storage).toEqual({ files });
    expect(declaredApp(run("0.2.18").declared).storage).toEqual({
      files: { ...files, snapshot: "stopped" },
    });
  });

  it("keeps the mail ports, what it provides and its mail needs for the preflight", () => {
    const generation = run();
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

  it("passes the core check on the released schema and on 0.2.15's", () => {
    expect(coreCheck(run().declared, CORE_TAG)).toEqual({ ok: true });
    const file = parse(run(NEXT_CORE).files["opscrew/declared.yaml"] ?? "");
    expect(file).toEqual(run(NEXT_CORE).declared);
    expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
  });

  it("reports exactly blocker G3 (the mail ports) without a core version", () => {
    const generation = run();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G3"]);
    expect(generation.blockers[0]?.message).toContain("25/tcp");
  });
});
