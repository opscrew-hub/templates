"use strict";
// Idempotent first-deploy bootstrap for Uptime Kuma 2.x.
// Runs database setup + migrations, sets trustProxy once, and creates the initial admin user if
// none exists yet. Never prints UPTIME_KUMA_ADMIN_PASSWORD.
//
// The table `opscrew_install` is there while the first install runs: a release that finds it empties
// the database and starts over, because Uptime Kuma can't go on with half of its tables. Only a
// database with no table at all gets it, so nothing of a site in use is ever removed.
const path = require("node:path");

const appDir = process.env.UPTIME_KUMA_APP_DIR || "/app";
const { SetupDatabase } = require(path.join(appDir, "server/setup-database"));
const Database = require(path.join(appDir, "server/database"));
const { R } = require(path.join(appDir, "node_modules/redbean-node"));
const passwordHash = require(path.join(appDir, "server/password-hash"));
const { Settings } = require(path.join(appDir, "server/settings"));
const mysql = require(path.join(appDir, "node_modules/mysql2/promise"));

const MARK = "opscrew_install";

/** Whether this is a new database, or one whose first install stopped; that one is emptied. */
async function startsInstall() {
  const connection = await mysql.createConnection({
    host: process.env.UPTIME_KUMA_DB_HOSTNAME,
    port: Number(process.env.UPTIME_KUMA_DB_PORT || 3306),
    database: process.env.UPTIME_KUMA_DB_NAME,
    user: process.env.UPTIME_KUMA_DB_USERNAME,
    password: process.env.UPTIME_KUMA_DB_PASSWORD,
  });
  try {
    const [rows] = await connection.query("SHOW TABLES");
    const tables = rows.map((row) => Object.values(row)[0]);
    if (tables.length === 0) {
      await connection.query("CREATE TABLE ?? (id INT)", [MARK]);
      return true;
    }
    if (!tables.includes(MARK)) return false;
    // An install makes one user and no monitor: more is a site imported over a stopped install.
    for (const [table, made] of [
      ["user", 1],
      ["monitor", 0],
    ]) {
      if (!tables.includes(table)) continue;
      const [more] = await connection.query("SELECT id FROM ?? WHERE id > ? LIMIT 1", [
        table,
        made,
      ]);
      if (more.length > 0) {
        throw new Error(
          `error: The database holds a site beside a stopped install, so nothing was changed. To keep the site, remove the table ${MARK} and deploy again.`,
        );
      }
    }
    console.log("An install stopped before its end; starting over.");
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const table of tables) {
      if (table !== MARK) await connection.query("DROP TABLE ??", [table]);
    }
    return true;
  } finally {
    await connection.end();
  }
}

async function main() {
  const username = process.env.UPTIME_KUMA_ADMIN_USER || "admin";
  const password = process.env.UPTIME_KUMA_ADMIN_PASSWORD || "";
  if (!password) {
    console.error("error: UPTIME_KUMA_ADMIN_PASSWORD must be set");
    process.exit(1);
  }

  const installing = await startsInstall();
  Database.initDataDir({});
  // Writes /app/data/db-config.json from UPTIME_KUMA_DB_* env vars.
  new SetupDatabase({}, null);
  await Database.connect(false, false, true);
  try {
    try {
      await Database.patch();
    } catch (error) {
      if (!/already locked/.test(error.message)) throw error;
      throw new Error(
        "error: An update of the database stopped before its end. Restore the snapshot taken before that release, then deploy again.",
      );
    }
    if ((await Settings.get("trustProxy")) === null) {
      await Settings.set("trustProxy", true, "general");
    }
    const row = await R.knex("user").count("id as count").first();
    if (Number(row?.count ?? 0) === 0) {
      const user = R.dispense("user");
      const hashed = await passwordHash.generate(password);
      Object.assign(user, { username, password: hashed });
      await R.store(user);
      // Its last step: without the mark the next release changes nothing.
      if (installing) await R.exec(`DROP TABLE ${MARK}`);
      console.log(`Created initial Uptime Kuma admin user: ${username}`);
    }
  } finally {
    await Database.close();
  }
}

// Node ends with 0 when it has nothing left to wait for, even with main() unfinished.
process.exitCode = 1;
// Uptime Kuma's settings start a timer that never stops, so Node wouldn't end by itself.
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : "Uptime Kuma bootstrap failed");
    process.exit(1);
  },
);
