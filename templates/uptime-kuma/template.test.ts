import { execFileSync, spawnSync } from "node:child_process";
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
  "docker.io/louislam/uptime-kuma@sha256:4028be66c425621731407e992343d486f7b74e4e28956de032ce85552285beaa";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/uptime-kuma"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Uptime Kuma template");
  entry = found;
  generation = run();
});

describe("the Uptime Kuma template", () => {
  it("validates as an available monitoring template with MIT licence", () => {
    expect(entry.template.id).toBe("uptime-kuma");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("monitoring");
    expect(entry.template.version).toBe("2.5.13");
    expect(entry.template.upstream.licence).toBe("MIT");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Uptime Kuma slim image at WORKDIR /app", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "USER root",
      "RUN install -d -o node -g node -m 0750 /app/data",
      "COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh opscrew-bootstrap.cjs /usr/local/bin/",
      "USER node",
      "WORKDIR /app",
      'ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]',
      'CMD ["node", "server/server.js"]',
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-bootstrap.cjs",
      "opscrew-entrypoint.sh",
      "opscrew-env.sh",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/louislam/uptime-kuma",
        tag: "2.5.13-slim",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 3001 with /api/entry-page, keeps /app/data, pairs with MariaDB, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 3001,
      healthPath: "/api/entry-page",
      maxBodyMb: 20,
      memoryMb: 512,
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
    expect(declaredApp(generation.declared).services).toEqual([{ kind: "mariadb", memoryMb: 384 }]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("generates the vaulted admin password and emits UPTIME_KUMA_ADMIN_USER", () => {
    expect(generation.generatedSecrets).toEqual(["UPTIME_KUMA_ADMIN_PASSWORD"]);
    expect(generation.variables).toEqual({
      UPTIME_KUMA_ADMIN_USER: "admin",
    });
  });

  it("releaseCommand bridges MariaDB, enables trustProxy, creates the initial admin once, and never prints the password", () => {
    const releaseScript = generation.files["opscrew-release.sh"] ?? "";
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    const bootstrapScript = generation.files["opscrew-bootstrap.cjs"] ?? "";
    expect(releaseScript).not.toMatch(/set\s+-[a-z]*x/);
    expect(envScript).not.toMatch(/set\s+-[a-z]*x/);

    const shBin =
      process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
        ? "C:\\Program Files\\Git\\bin\\sh.exe"
        : "sh";

    const dir = mkdtempSync(join(tmpdir(), "uptime-kuma-release-"));
    try {
      const appDir = join(dir, "app");
      mkdirSync(join(appDir, "server"), { recursive: true });
      mkdirSync(join(appDir, "node_modules", "redbean-node"), { recursive: true });
      mkdirSync(join(appDir, "node_modules", "mysql2"), { recursive: true });

      const statePath = join(dir, "state.json");
      writeFileSync(
        statePath,
        JSON.stringify({ tables: [], users: [], settings: {}, dbCalls: [] }),
        "utf8",
      );

      const stateHelper = `
const fs = require("node:fs");
const p = ${JSON.stringify(statePath)};
exports.read = () => JSON.parse(fs.readFileSync(p, "utf8"));
exports.write = (s) => fs.writeFileSync(p, JSON.stringify(s), "utf8");
`;
      writeFileSync(join(appDir, "server", "_state.js"), stateHelper, "utf8");
      writeFileSync(
        join(appDir, "server", "setup-database.js"),
        `const st = require("./_state");
exports.SetupDatabase = class {
  constructor() {
    const s = st.read();
    s.dbEnv = {
      type: process.env.UPTIME_KUMA_DB_TYPE,
      host: process.env.UPTIME_KUMA_DB_HOSTNAME,
      port: process.env.UPTIME_KUMA_DB_PORT,
      name: process.env.UPTIME_KUMA_DB_NAME,
      user: process.env.UPTIME_KUMA_DB_USERNAME,
      hasPass: Boolean(process.env.UPTIME_KUMA_DB_PASSWORD),
    };
    st.write(s);
  }
};`,
        "utf8",
      );
      writeFileSync(
        join(appDir, "server", "database.js"),
        `const st = require("./_state");
module.exports = {
  initDataDir() { const s = st.read(); s.dbCalls.push("initDataDir"); st.write(s); },
  async connect() {
    const s = st.read();
    s.dbCalls.push("connect");
    if (!s.tables.includes("user")) s.tables.push("heartbeat", "user");
    st.write(s);
  },
  async patch() { const s = st.read(); s.dbCalls.push("patch"); st.write(s); },
  async close() { const s = st.read(); s.dbCalls.push("close"); st.write(s); },
};`,
        "utf8",
      );
      writeFileSync(
        join(appDir, "server", "password-hash.js"),
        `exports.generate = async (pw) => "hashed:" + pw.length;
exports.verify = (pw, hash) => hash === "hashed:" + pw.length;`,
        "utf8",
      );
      writeFileSync(
        join(appDir, "server", "settings.js"),
        `const st = require("./_state");
exports.Settings = {
  async get(k) {
    // As the real one does; the release command must end all the same.
    setInterval(() => {}, 60_000);
    const s = st.read();
    return k in s.settings ? s.settings[k] : null;
  },
  async set(k, v) { const s = st.read(); s.settings[k] = v; st.write(s); },
};`,
        "utf8",
      );
      writeFileSync(
        join(appDir, "node_modules", "redbean-node", "index.js"),
        `const st = require("../../server/_state");
exports.R = {
  knex() { return { count() { return { async first() { return { count: st.read().users.length }; } }; } }; },
  dispense() { return {}; },
  async store(u) {
    const s = st.read();
    if (s.failStore) throw Object.assign(new Error("insert into user " + u.password), { code: "ER_TEST" });
    s.users.push(u);
    st.write(s);
  },
  async exec(sql) {
    const s = st.read();
    s.tables = s.tables.filter((table) => sql !== "DROP TABLE " + table);
    st.write(s);
  },
};`,
        "utf8",
      );
      writeFileSync(
        join(appDir, "node_modules", "mysql2", "promise.js"),
        `const st = require("../../server/_state");
exports.createConnection = async () => ({
  async query(sql, [table] = []) {
    const s = st.read();
    if (sql.startsWith("SELECT")) return [table === "user" ? s.users : (s.rows?.[table] ?? [])];
    if (sql.startsWith("CREATE")) s.tables.push(table);
    if (sql.startsWith("DROP")) {
      s.tables = s.tables.filter((name) => name !== table);
      if (table === "user") s.users = [];
    }
    st.write(s);
    return [s.tables.map((name) => ({ Tables_in_kuma: name }))];
  },
  async end() {},
});`,
        "utf8",
      );

      const envPath = join(dir, "opscrew-env.sh");
      const releasePath = join(dir, "opscrew-release.sh");
      const bootstrapPath = join(dir, "opscrew-bootstrap.cjs");
      writeFileSync(envPath, envScript, "utf8");
      writeFileSync(releasePath, releaseScript, "utf8");
      writeFileSync(bootstrapPath, bootstrapScript, "utf8");
      chmodSync(envPath, 0o755);
      chmodSync(releasePath, 0o755);
      chmodSync(bootstrapPath, 0o755);

      const secretValue = `pw_${randomBytes(16).toString("hex")}`;
      const dbPass = `db_${randomBytes(12).toString("hex")}`;
      const runEnv = {
        ...process.env,
        OPSCREW_ENV_SCRIPT: envPath,
        OPSCREW_BOOTSTRAP_SCRIPT: bootstrapPath,
        UPTIME_KUMA_APP_DIR: appDir,
        DB_HOST: "db",
        DB_PORT: "3306",
        DB_NAME: "kuma",
        DB_USER: "kuma",
        DB_PASSWORD: dbPass,
        UPTIME_KUMA_ADMIN_USER: "admin",
        UPTIME_KUMA_ADMIN_PASSWORD: secretValue,
      };

      const firstOut = execFileSync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
      });
      expect(firstOut).toContain("Created initial Uptime Kuma admin user: admin");
      expect(firstOut).not.toContain(secretValue);
      expect(firstOut).not.toContain(dbPass);

      const secondOut = execFileSync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
      });
      expect(secondOut).toBe("");
      expect(secondOut).not.toContain(secretValue);

      const state = JSON.parse(readFileSync(statePath, "utf8")) as {
        tables: string[];
        users: { username: string; password: string }[];
        settings: Record<string, unknown>;
        dbEnv: Record<string, unknown>;
        dbCalls: string[];
      };
      expect(state.users).toEqual([
        { username: "admin", password: `hashed:${secretValue.length}` },
      ]);
      expect(state.settings).toEqual({ trustProxy: true });
      expect(state.tables).toEqual(["heartbeat", "user"]);
      expect(state.dbEnv).toEqual({
        type: "mariadb",
        host: "db",
        port: "3306",
        name: "kuma",
        user: "kuma",
        hasPass: true,
      });
      expect(state.dbCalls).toEqual([
        "initDataDir",
        "connect",
        "patch",
        "close",
        "initDataDir",
        "connect",
        "patch",
        "close",
      ]);

      // A first install that stopped halfway starts over.
      const stopped = {
        ...state,
        tables: ["opscrew_install", "user"],
      };
      writeFileSync(statePath, JSON.stringify(stopped), "utf8");
      const thirdOut = execFileSync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
      });
      expect(thirdOut).toContain("starting over");
      const after = JSON.parse(readFileSync(statePath, "utf8")) as typeof state;
      expect(after.users).toEqual(state.users);
      expect(after.tables).toEqual(["heartbeat", "user"]);

      // What a stopped install didn't make stays, and so does a part of a site.
      const refused = (before: object, message: string) => {
        writeFileSync(statePath, JSON.stringify(before), "utf8");
        const result = spawnSync(shBin, [releasePath], {
          env: runEnv,
          encoding: "utf8",
          timeout: 20_000,
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(message);
        return result.stderr;
      };
      const beside = "beside a stopped install";
      const own = state.users[0];
      for (const site of [
        { ...stopped, users: [{ username: "someone", password: own?.password }] },
        { ...stopped, users: [own && { ...own, password: `${own.password}0` }] },
        { ...stopped, users: [own, own && { ...own, username: "second" }] },
        { ...stopped, tables: ["opscrew_install", "status_page"], rows: { status_page: [{}] } },
      ]) {
        refused(site, beside);
        expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual(site);
      }
      const part = { ...state, tables: ["monitor", "user"], users: [], rows: { monitor: [{}] } };
      refused(part, "only part of a site");
      expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual(part);

      // A failed insert names no value.
      const failed = refused(
        { ...state, tables: [], users: [], failStore: true },
        "could not be saved (ER_TEST)",
      );
      expect(failed).not.toContain("hashed:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45_000);
});
