"use strict";
// Idempotent first-deploy bootstrap for Uptime Kuma 2.x.
// Runs database setup + migrations, sets trustProxy once, and creates the initial admin user if
// none exists yet. Never prints UPTIME_KUMA_ADMIN_PASSWORD.
const path = require("node:path");

const appDir = process.env.UPTIME_KUMA_APP_DIR || "/app";
const { SetupDatabase } = require(path.join(appDir, "server/setup-database"));
const Database = require(path.join(appDir, "server/database"));
const { R } = require(path.join(appDir, "node_modules/redbean-node"));
const passwordHash = require(path.join(appDir, "server/password-hash"));
const { Settings } = require(path.join(appDir, "server/settings"));

async function main() {
  const username = process.env.UPTIME_KUMA_ADMIN_USER || "admin";
  const password = process.env.UPTIME_KUMA_ADMIN_PASSWORD || "";
  if (!password) {
    console.error("error: UPTIME_KUMA_ADMIN_PASSWORD must be set");
    process.exit(1);
  }

  Database.initDataDir({});
  // Writes /app/data/db-config.json from UPTIME_KUMA_DB_* env vars.
  new SetupDatabase({}, null);
  await Database.connect(false, false, true);
  try {
    await Database.patch();
    if ((await Settings.get("trustProxy")) === null) {
      await Settings.set("trustProxy", true, "general");
    }
    const row = await R.knex("user").count("id as count").first();
    if (Number(row?.count ?? 0) === 0) {
      const user = R.dispense("user");
      const hashed = await passwordHash.generate(password);
      Object.assign(user, { username, password: hashed });
      await R.store(user);
      console.log(`Created initial Uptime Kuma admin user: ${username}`);
    }
  } finally {
    await Database.close();
  }
}

// Uptime Kuma's settings start a timer that never stops, so Node wouldn't end by itself.
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : "Uptime Kuma bootstrap failed");
    process.exit(1);
  },
);
