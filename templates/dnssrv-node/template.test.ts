import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type CatalogEntry,
  declaredApp,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };

/**
 * The SHA-256 of the agent's file as committed here, LF line ends: the build the DNS module
 * commits, copied byte for byte. A new agent is a new copy of the file and a new pin.
 */
const AGENT_SHA256 = "6f1e59015cd55bb66c6d602e6b2b5333065d3cede7821e25a2fa204c54348745";
const AGENT = "dnssrv-node-agent.mjs";

const PINS = {
  app: {
    repository: "docker.io/powerdns/dnsdist-20",
    tag: "2.0.12",
    digest: "sha256:f77615179b015637b8736d550343c99235c01539ac60dcfa4a6e02f4ffc46d05",
  },
  node: {
    repository: "docker.io/library/node",
    tag: "26.14.0-trixie-slim",
    digest: "sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389",
  },
  // The same pin as the hosted PowerDNS the DNS module runs.
  pdns: {
    repository: "docker.io/powerdns/pdns-auth-49",
    tag: "4.9.20",
    digest: "sha256:2d0245f6462b4162d515f6966f4e51bf26e8416ac795ea3d51e42956783cffcb",
  },
} as const;

const pinned = (name: keyof typeof PINS) => `${PINS[name].repository}@${PINS[name].digest}`;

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/dnssrv-node"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the DNS node template");
  entry = found;
});

describe("the DNS node template", () => {
  it("is an available DNS template for a server, with no rollback or restore", () => {
    const t = entry.template;
    expect(t).toMatchObject({ id: "dnssrv-node", category: "dns", stage: "available" });
    expect(t.version).toBe("2.0.12");
    expect(t.upstream.licence).toBe("GPL-2.0-only AND MIT");
    expect(t.targets).toEqual(["server"]);
    expect(t.actions).toEqual(["deploy", "upgrade", "logs", "destroy"]);
    expect(t.web).toBeUndefined();
  });

  it("asks for nothing, and tells an existing node what became of its pull interval", () => {
    const t = entry.template;
    expect(t.settings?.filter(({ fill }) => fill !== "dashboard")).toEqual([]);
    expect(t.upgradeNote).toBe(
      "The node's pull interval is no longer a setting. A node made with it keeps its interval until you remove DNSSRV_PULL_SECONDS from its plan. It then pulls every 30 seconds.",
    );
    const agent = entry.files[AGENT] ?? "";
    expect(agent).toContain('value("DNSSRV_PULL_SECONDS")');
    expect(agent).toMatch(/DEFAULT_PULL_SECONDS = 30;/);
  });

  it("pins dnsdist 2.0, the official Node image and PowerDNS 4.9 by their index digests", () => {
    expect(entry.template.images).toEqual(PINS);
  });

  describe("the agent's file", () => {
    const bytes = readFileSync(new URL(`./files/${AGENT}`, import.meta.url));

    it("is the pinned build, byte for byte, with LF line ends", () => {
      expect(bytes.includes(0x0d), "the file has a CR: check it out with LF line ends").toBe(false);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(AGENT_SHA256);
    });

    it("is copied into the user's repository as it is", () => {
      expect(run(NEXT_CORE).files[AGENT]).toBe(bytes.toString("utf8"));
    });

    it("finds PowerDNS at the companion `pdns`'s API port by default", () => {
      const text = bytes.toString("utf8");
      expect(text).toContain('export const DEFAULT_PDNS_URL = "http://pdns:8081";');
      expect(entry.template.companions?.map((companion) => companion.image)).toEqual(["pdns"]);
    });

    it("reads every variable the template declares, and the two it leaves to the agent's defaults", () => {
      const text = bytes.toString("utf8");
      const declared = declaredApp(run(NEXT_CORE).declared).app.env.map(
        (variable) => variable.name,
      );
      expect(declared).toEqual(["DNSSRV_URL", "DNSSRV_NODE_TOKEN", "PDNS_AUTH_API_KEY"]);
      for (const name of [...declared, "PDNS_AUTH_API_URL", "DNSSRV_PULL_SECONDS"]) {
        expect(text).toContain(`value("${name}")`);
      }
    });
  });

  describe("the starter files", () => {
    it("are the Dockerfile, dnsdist's configuration, the agent and the declared app", () => {
      expect(Object.keys(run().files).sort()).toEqual([
        "Dockerfile",
        "dnsdist.conf",
        AGENT,
        "opscrew/declared.yaml",
      ]);
    });

    it("build dnsdist's image with its configuration, the agent and the Node binary", () => {
      const dockerfile = run().files.Dockerfile ?? "";
      const lines = dockerfile.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
      expect(lines).toEqual([
        `FROM ${pinned("app")}`,
        "USER root",
        "RUN apt-get update \\",
        "    && apt-get install -y --no-install-recommends libatomic1 \\",
        "    && rm -rf /var/lib/apt/lists/* \\",
        "    && install -d -o root -g root -m 0755 /opt/dnssrv",
        `COPY --from=${pinned("node")} --chown=root:root --chmod=0755 /usr/local/bin/node /usr/local/bin/node`,
        "COPY --chown=root:root --chmod=0644 dnsdist.conf /etc/dnsdist/dnsdist.conf",
        `COPY --chown=root:root --chmod=0644 ${AGENT} /opt/dnssrv/${AGENT}`,
        "USER pdns",
        'ENTRYPOINT ["/usr/bin/tini", "--"]',
        'CMD ["/usr/local/bin/dnsdist-startup"]',
        "WORKDIR /var/lib",
      ]);
    });

    it("run the worker's command in place of dnsdist: the start script is the CMD, not the ENTRYPOINT", () => {
      const dockerfile = run().files.Dockerfile ?? "";
      expect(dockerfile).not.toMatch(/^ENTRYPOINT .*dnsdist-startup/m);
      expect(entry.template.workers?.map((worker) => worker.command)).toEqual([
        `node /opt/dnssrv/${AGENT}`,
      ]);
    });

    it("configure dnsdist on port 53 for everyone, with a packet cache, rate limits and ANY dropped", () => {
      const conf = run().files["dnsdist.conf"] ?? "";
      expect(conf).toContain('setLocal("0.0.0.0:53")');
      expect(conf).toContain('setACL({ "0.0.0.0/0", "::/0" })');
      expect(conf).toContain("addAction(QTypeRule(DNSQType.ANY), DropAction())");
      expect(conf).toMatch(/^pc = newPacketCache\(100000, \{ maxTTL = 20,/m);
      expect(conf).toContain('getPool(""):setCache(pc)');
      expect(conf).toContain("local limits = dynBlockRulesGroup()");
      expect(conf).toMatch(/^limits:setQueryRate\(200, 10, .*DNSAction\.Truncate\)$/m);
      expect(conf).toMatch(/^limits:setRCodeRate\(DNSRCode\.NXDOMAIN, 50, 10, /m);
      expect(conf).toMatch(/^limits:setRCodeRate\(DNSRCode\.SERVFAIL, 20, 10, /m);
      expect(conf).toMatch(
        /^function maintenance\(\)\n {2}followPdns\(\)\n {2}limits:apply\(\)\nend$/m,
      );
    });

    it("find PowerDNS by its name with getAddressInfo, and follow it to a new address", () => {
      const conf = run().files["dnsdist.conf"] ?? "";
      expect(conf).toContain('getAddressInfo("pdns", pdnsResolved)');
      expect(conf).toContain('newServer({ address = pdnsFound .. ":53", name = "pdns" })');
      expect(conf).toContain("rmServer(pdnsServer)");
    });
  });

  describe("generated for core 0.2.15", () => {
    let generation: Generation;
    beforeAll(() => {
      generation = run(NEXT_CORE);
    });

    it("has no blockers", () => {
      expect(generation.blockers).toEqual([]);
    });

    it("publishes port 53 over UDP and TCP from the app, which runs a process health check", () => {
      expect(declaredApp(generation.declared).app.publicPorts).toEqual([
        { port: 53, protocol: "udp", purpose: expect.stringMatching(/^DNS queries over UDP/) },
        { port: 53, protocol: "tcp", purpose: expect.stringMatching(/^DNS queries over TCP/) },
      ]);
      expect(declaredApp(generation.declared).app).toMatchObject({
        healthCheck: { kind: "process" },
        memoryMb: 256,
        build: { builder: "own-dockerfile" },
      });
      expect(declaredApp(generation.declared).app).not.toHaveProperty("port");
    });

    it("runs PowerDNS as the companion `pdns`, with its key, its arguments and its folder", () => {
      expect(declaredApp(generation.declared).companions).toEqual([
        {
          name: "pdns",
          image: PINS.pdns,
          memoryMb: 256,
          command: ["--expand-alias=yes", "--resolver=127.0.0.11:53"],
          envFrom: ["PDNS_AUTH_API_KEY"],
          volumes: [{ volume: "powerdns", target: "/var/lib/powerdns" }],
        },
      ]);
      expect(declaredApp(generation.declared).storage).toEqual({
        volumes: [{ name: "powerdns", dir: "powerdns", purpose: expect.any(String) }],
      });
      // The zones come back from the dashboard, so a snapshot needs no copy of a database in use.
      expect(declaredApp(run("0.2.18").declared).storage).toMatchObject({
        volumes: [{ name: "powerdns", snapshot: "none" }],
      });
    });

    it("runs the pull agent as the worker `agent`, from the app's image", () => {
      expect(declaredApp(generation.declared).processes.workers).toEqual([
        { name: "agent", command: "node /opt/dnssrv/dnssrv-node-agent.mjs", memoryMb: 128 },
      ]);
    });

    it("declares the settings, the member's token and the generated PowerDNS key, never a value", () => {
      expect(declaredApp(generation.declared).app.env).toEqual([
        { name: "DNSSRV_URL", secret: false },
        { name: "DNSSRV_NODE_TOKEN", secret: true },
        { name: "PDNS_AUTH_API_KEY", secret: true },
      ]);
      expect(generation.variables).toEqual({ DNSSRV_URL: "https://dashboard.example.com" });
      expect(generation.generatedSecrets).toEqual(["PDNS_AUTH_API_KEY"]);
    });

    it("asks the member for nothing: the dashboard fills its own address", () => {
      expect(entry.template.settings?.map(({ key, fill }) => [key, fill])).toEqual([
        ["dashboard-url", "dashboard"],
      ]);
    });

    it("writes a declared app that fits the core's 0.2.15 schema", () => {
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file).toEqual(generation.declared);
      expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
    });
  });

  it("reports G3 and G6 without a core version, as every template that needs 0.2.15 does", () => {
    const generation = run();
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G3", "G6"]);
    expect(generation.blockers.find((blocker) => blocker.code === "G6")).toMatchObject({
      images: ["pdns"],
    });
    expect(generation.declared).not.toHaveProperty("companions");
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });
});
