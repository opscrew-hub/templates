import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { coreCheck, MAILCOW_CORE } from "../../scripts/core-check";
import {
  blockers,
  CORE_DEPLOYS,
  coreDeploys,
  DECLARED_FILE,
  declaredApp,
  generate,
  isDeclaredMailServer,
  isTimeZone,
  TemplateSchema,
  validateCatalog,
} from "./index";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DIGEST = `sha256:${"0123456789abcdef".repeat(4)}`;
const encode = (text: string) => new TextEncoder().encode(text);

function mailcowTemplateRaw(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "mailcow",
    name: "mailcow",
    summary:
      "A complete mail server suite for your domains on a server of its own, with webmail, calendars, contacts, antispam and antivirus.",
    category: "mail",
    stage: "available",
    runtime: "mailcow",
    upstream: {
      homepage: "https://mailcow.email",
      source: "https://github.com/mailcow/mailcow-dockerized",
      licence: "GPL-3.0-only",
    },
    version: "2026-12a",
    images: {},
    ports: [
      { port: 25, protocol: "tcp", purpose: "SMTP, mail from other servers." },
      { port: 80, protocol: "tcp", purpose: "HTTP, Let's Encrypt certificates." },
      { port: 443, protocol: "tcp", purpose: "HTTPS, webmail and administration." },
      { port: 587, protocol: "tcp", purpose: "SMTP submission with STARTTLS." },
    ],
    resources: { memoryMb: { minimum: 6144, recommended: 8192 }, diskGb: 20 },
    provides: { smtp: { submission: 587, implicitTls: 465 } },
    mail: { inbound: true, outbound: true, records: ["mx", "spf", "dkim", "dmarc", "ptr"] },
    targets: ["server"],
    actions: ["deploy", "restore", "destroy"],
    ...changes,
  };
}

describe("TemplateSchema: mailcow runtime", () => {
  it("accepts runtime: mailcow with empty images, omitted workdir, and mail ports including 80 and 443", () => {
    const parsed = TemplateSchema.safeParse(mailcowTemplateRaw());
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.runtime).toBe("mailcow");
    expect(parsed.data.images).toEqual({});
  });

  it("refuses portainer in targets for runtime: mailcow", () => {
    const parsed = TemplateSchema.safeParse(
      mailcowTemplateRaw({ targets: ["server", "portainer"] }),
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["targets", 1],
          message: expect.stringMatching(/Portainer/i),
        }),
      ]),
    );
  });

  it("refuses SSH port 22/tcp even on runtime: mailcow", () => {
    const parsed = TemplateSchema.safeParse(
      mailcowTemplateRaw({ ports: [{ port: 22, protocol: "tcp", purpose: "SSH" }] }),
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((i) => i.path.join(".") === "ports.0.port")).toBe(true);
  });

  it("refuses images, workdir, web, storage, services, workers, companions, app, releaseCommand, game, smtp, settings, secrets, and picker", () => {
    const cases: [string, Record<string, unknown>, string][] = [
      [
        "images",
        { images: { app: { repository: "ghcr.io/mailcow/nginx", tag: "1.0", digest: DIGEST } } },
        "images",
      ],
      ["workdir", { workdir: "/opt/mailcow-dockerized" }, "workdir"],
      ["web", { web: { port: 80, healthPath: "/" } }, "web"],
      ["storage", { storage: [{ path: "/var/vmail", purpose: "Mailboxes" }] }, "storage"],
      [
        "services",
        { services: [{ kind: "mariadb", memoryMb: 512, licence: "GPL-2.0" }] },
        "services",
      ],
      ["workers", { workers: [{ name: "worker", command: "true" }] }, "workers"],
      ["companions", { companions: [{ image: "redis", memoryMb: 128 }] }, "companions"],
      ["app", { app: { capAdd: ["CHOWN"] } }, "app"],
      ["releaseCommand", { releaseCommand: "true" }, "releaseCommand"],
      ["game", { game: { console: "attach" } }, "game"],
      [
        "smtp",
        {
          smtp: {
            need: "optional",
            env: { host: "SMTP_HOST", port: "SMTP_PORT", tls: "SMTP_TLS", from: "SMTP_FROM" },
            tlsValues: { starttls: "starttls", implicit: "tls", none: "none" },
          },
        },
        "smtp",
      ],
      [
        "settings",
        {
          settings: [
            {
              key: "hostname",
              label: "Host",
              env: "MAILCOW_HOSTNAME",
              type: "hostname",
              required: true,
            },
          ],
        },
        "settings",
      ],
      [
        "secrets",
        { secrets: [{ key: "admin-key", label: "Admin key", env: "ADMIN_KEY", source: "user" }] },
        "secrets",
      ],
      ["picker", { picker: "linuxgsm" }, "picker"],
    ];
    for (const [label, patch, expectedPath] of cases) {
      const parsed = TemplateSchema.safeParse(mailcowTemplateRaw(patch));
      expect(parsed.success, label).toBe(false);
      expect(
        parsed.error?.issues.some((i) => i.path.join(".") === expectedPath),
        `${label}: ${JSON.stringify(parsed.error?.issues)}`,
      ).toBe(true);
    }
  });
});

describe("CORE_DEPLOYS.mailcow and G10 blocker", () => {
  it("sets CORE_DEPLOYS.mailcow to 0.2.18 and compares semver numerically", () => {
    expect(CORE_DEPLOYS.mailcow).toBe("0.2.18");
    expect(coreDeploys("mailcow", undefined)).toBe(false);
    expect(coreDeploys("mailcow", "0.2.16")).toBe(false);
    expect(coreDeploys("mailcow", "0.2.17")).toBe(false);
    expect(coreDeploys("mailcow", "0.2.18")).toBe(true);
    expect(coreDeploys("mailcow", "0.2.100")).toBe(true);
    expect(coreDeploys("mailcow", "0.10.0")).toBe(true);
    expect(coreDeploys("mailcow", "1.0.0")).toBe(true);
  });

  it("emits G10 naming OpsCrew 0.2.18 below 0.2.18 and clears it at 0.2.18+", () => {
    const t = TemplateSchema.parse(mailcowTemplateRaw());
    expect(blockers(t, {}, {})).toEqual([
      expect.objectContaining({ code: "G10", message: expect.stringContaining("0.2.18") }),
    ]);
    expect(blockers(t, {}, { coreVersion: "0.2.17" }).map((b) => b.code)).toEqual(["G10"]);
    expect(blockers(t, {}, { coreVersion: "0.2.18" })).toEqual([]);
    expect(blockers(t, {}, { coreVersion: "0.3.0" })).toEqual([]);
  });
});

describe("isTimeZone", () => {
  it("accepts IANA time zone names and refuses offsets or arbitrary text", () => {
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Europe/Berlin")).toBe(true);
    expect(isTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(isTimeZone("Etc/GMT+2")).toBe(true);
    expect(isTimeZone("europe/berlin")).toBe(false);
    expect(isTimeZone("+02:00")).toBe(false);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
});

describe("generate and validateCatalog for mailcow", () => {
  it("validates a mailcow template without Dockerfile and refuses one with a Dockerfile", () => {
    const valid = new Map<string, Uint8Array>([
      ["catalog.yaml", encode("schemaVersion: 1\n")],
      [
        "templates/mailcow/template.yaml",
        encode(
          [
            "id: mailcow",
            "name: mailcow",
            "summary: Dedicated mail server.",
            "category: mail",
            "stage: available",
            "runtime: mailcow",
            "upstream:",
            "  homepage: https://mailcow.email",
            "  source: https://github.com/mailcow/mailcow-dockerized",
            "  licence: GPL-3.0-only",
            "version: 2026-12a",
            "images: {}",
            "resources:",
            "  memoryMb:",
            "    minimum: 6144",
            "    recommended: 8192",
            "  diskGb: 20",
            "mail:",
            "  inbound: true",
            "  outbound: true",
            "  records: [mx, spf, dkim, dmarc, ptr]",
            "targets: [server]",
            "actions: [deploy, restore, destroy]",
            "",
          ].join("\n"),
        ),
      ],
      [
        "templates/mailcow/sample-inputs.yaml",
        encode(
          [
            "settings: {}",
            "mailcow:",
            "  hostname: mail.example.com",
            "  domain: example.com",
            "  timezone: Europe/Berlin",
            "",
          ].join("\n"),
        ),
      ],
    ]);

    const ok = validateCatalog(valid);
    expect(ok.ok, JSON.stringify(ok)).toBe(true);

    const withDockerfile = new Map(valid);
    withDockerfile.set("templates/mailcow/files/Dockerfile", encode("FROM scratch\n"));
    const bad = validateCatalog(withDockerfile);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems.some((p) => p.message.includes("Dockerfile"))).toBe(true);
    }
  });

  it("generates opscrew/declared.yaml with mailServer only and validates against Core 0.2.18", () => {
    const t = TemplateSchema.parse(mailcowTemplateRaw());
    const inputs = {
      settings: {},
      mailcow: {
        hostname: "mail.example.com",
        domain: "example.com",
        timezone: "Europe/Berlin",
      },
    };
    const first = generate(t, {}, inputs, { commit: COMMIT, coreVersion: "0.2.18" });
    const second = generate(t, {}, inputs, { commit: COMMIT, coreVersion: "0.2.18" });
    expect(first.ok).toBe(true);
    expect(first).toEqual(second);
    if (!first.ok) return;

    expect(first.generation.blockers).toEqual([]);
    expect(first.generation.declared).toEqual({
      schemaVersion: 1,
      mailServer: {
        runtime: "mailcow",
        hostname: "mail.example.com",
        domain: "example.com",
        timezone: "Europe/Berlin",
      },
    });
    expect(Object.keys(first.generation.files).sort()).toEqual(["README.md", DECLARED_FILE]);
    expect(parse(first.generation.files[DECLARED_FILE] ?? "")).toEqual(first.generation.declared);
    expect(coreCheck(first.generation.declared, MAILCOW_CORE)).toEqual({ ok: true });
    expect(first.generation.variables).toEqual({});
    expect(first.generation.generatedSecrets).toEqual([]);
    expect(first.generation.pins).toEqual({});
    expect(first.generation.files["README.md"]).toContain("6 GB");
    expect(first.generation.files["README.md"]).toContain("20 GB");
    expect(first.generation.files["README.md"]).toContain("port 25");
    expect(first.generation.files["README.md"]).toContain("before creating the server");
    expect(first.generation.files["README.md"]).toContain("never open it");
    expect(first.generation.files["README.md"]).toContain("delivery isn't guaranteed");
    expect(first.generation.files["README.md"]).toContain("reverse DNS");
    expect(isDeclaredMailServer(first.generation.declared)).toBe(true);
    expect(() => declaredApp(first.generation.declared)).toThrow(/mailServer/);
  });

  it("keeps G10 blocker below OpsCrew 0.2.18 while still generating the preview files", () => {
    const t = TemplateSchema.parse(mailcowTemplateRaw());
    const result = generate(
      t,
      {},
      {
        settings: {},
        mailcow: {
          hostname: "mail.example.com",
          domain: "example.com",
          timezone: "UTC",
        },
      },
      { commit: COMMIT, coreVersion: "0.2.17" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.generation.blockers).toEqual([
      expect.objectContaining({ code: "G10", message: expect.stringContaining("0.2.18") }),
    ]);
    expect(result.generation.declared.mailServer).toEqual({
      runtime: "mailcow",
      hostname: "mail.example.com",
      domain: "example.com",
      timezone: "UTC",
    });
  });

  it("refuses hostname outside the mail domain, autodiscover/autoconfig, bad timezone, top-level domain, and missing mailcow", () => {
    const t = TemplateSchema.parse(mailcowTemplateRaw());

    const outsideDomain = generate(
      t,
      {},
      {
        settings: {},
        mailcow: { hostname: "mail.other.example", domain: "example.com", timezone: "UTC" },
      },
      { commit: COMMIT, coreVersion: "0.2.18" },
    );
    expect(outsideDomain.ok).toBe(false);
    if (!outsideDomain.ok) {
      expect(outsideDomain.problems.some((p) => p.path === "mailcow.hostname")).toBe(true);
    }

    for (const reserved of ["autodiscover.example.com", "autoconfig.example.com"]) {
      const bad = generate(
        t,
        {},
        {
          settings: {},
          mailcow: { hostname: reserved, domain: "example.com", timezone: "UTC" },
        },
        { commit: COMMIT, coreVersion: "0.2.18" },
      );
      expect(bad.ok, reserved).toBe(false);
      if (!bad.ok) {
        expect(bad.problems.some((p) => p.path === "mailcow.hostname")).toBe(true);
      }
    }

    const badTz = generate(
      t,
      {},
      {
        settings: {},
        mailcow: { hostname: "mail.example.com", domain: "example.com", timezone: "+02:00" },
      },
      { commit: COMMIT, coreVersion: "0.2.18" },
    );
    expect(badTz.ok).toBe(false);
    if (!badTz.ok) {
      expect(badTz.problems.some((p) => p.path === "mailcow.timezone")).toBe(true);
    }

    const missing = generate(t, {}, { settings: {} }, { commit: COMMIT, coreVersion: "0.2.18" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.problems.some((p) => p.path === "mailcow")).toBe(true);
    }

    const withTopLevelDomain = generate(
      t,
      {},
      {
        domain: "mail.example.com",
        settings: {},
        mailcow: { hostname: "mail.example.com", domain: "example.com", timezone: "UTC" },
      },
      { commit: COMMIT, coreVersion: "0.2.18" },
    );
    expect(withTopLevelDomain.ok).toBe(false);
    if (!withTopLevelDomain.ok) {
      expect(withTopLevelDomain.problems.some((p) => p.path === "domain")).toBe(true);
    }
  });

  it("refuses inputs.mailcow on a Docker template", () => {
    const dockerTemplate = TemplateSchema.parse({
      id: "noteboard",
      name: "Noteboard",
      summary: "A small noteboard app.",
      category: "files",
      stage: "available",
      upstream: {
        homepage: "https://example.com/noteboard",
        source: "https://example.com/noteboard/source",
        licence: "MIT",
      },
      version: "1.0.0",
      images: {
        app: { repository: "docker.io/example/noteboard", tag: "1.0.0", digest: DIGEST },
      },
      workdir: "/srv/noteboard",
      web: { port: 8080, healthPath: "/health" },
      resources: { memoryMb: { minimum: 128, recommended: 256 }, diskGb: 1 },
      targets: ["server"],
      actions: ["deploy"],
    });
    const res = generate(
      dockerTemplate,
      {},
      {
        settings: {},
        mailcow: { hostname: "mail.example.com", domain: "example.com", timezone: "UTC" },
      },
      { commit: COMMIT, coreVersion: "0.2.18" },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.problems.some((p) => p.path === "mailcow")).toBe(true);
    }
  });
});
