// Registers Immich's administrator before anyone can reach the site. Immich lets the first visitor
// do that, so on a database without an administrator it runs here on 127.0.0.1 only, on another port
// than the health check's, until the account exists. It prints no secret.
//
// Any administrator in the database, also a deleted one, means there is nothing to do. The database
// is asked, not Immich: Immich notes "setup complete" after it has made the account, so stopped
// between the two it would accept a second administrator.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";

const URL = "http://127.0.0.1:2284/api";
const { IMMICH_ADMIN_EMAIL: email, IMMICH_ADMIN_PASSWORD: password, ...env } = process.env;

function stop(message) {
  console.error(`OpsCrew: ${message}`);
  process.exit(1);
}

async function hasAdmin() {
  // Immich's own PostgreSQL client and its own defaults.
  const { default: postgres } = createRequire("/usr/src/app/server/package.json")("postgres");
  const sql = postgres({
    host: env.DB_HOSTNAME || "database",
    port: Number(env.DB_PORT || 5432),
    username: env.DB_USERNAME || "postgres",
    password: env.DB_PASSWORD,
    database: env.DB_DATABASE_NAME || "immich",
    max: 1,
    connect_timeout: 5,
  });
  try {
    const rows = await sql`SELECT 1 FROM "user" WHERE "isAdmin" LIMIT 1`;
    return rows.length > 0;
  } catch (error) {
    if (error.code === "42P01") return false; // No table yet: a new database.
    throw error;
  } finally {
    await sql.end({ timeout: 1 });
  }
}

let ready;
for (let tries = 0; ready === undefined; tries += 1) {
  try {
    ready = await hasAdmin();
  } catch (error) {
    if (tries === 30) stop(`the database can't be read: ${error.message}`);
    await sleep(1000);
  }
}
if (ready) process.exit(0);
if (!email || !password) stop("the administrator's email or password is missing.");

console.log("OpsCrew: a new database. Registering the administrator before the site opens.");
const server = spawn("start.sh", [], {
  detached: true, // A process group of its own, so that all of it can be stopped.
  stdio: "inherit",
  env: {
    ...env,
    IMMICH_HOST: "127.0.0.1",
    IMMICH_PORT: "2284",
    IMMICH_ALLOW_SETUP: "true",
    IMMICH_WORKERS_INCLUDE: "api",
  },
});
const ended = new Promise((resolve) => server.once("exit", resolve));
let running = true;
ended.then(() => {
  running = false;
});
const answers = () =>
  fetch(`${URL}/server/ping`).then(
    (response) => response.ok,
    () => false,
  );
while (!(await answers())) {
  if (!running) stop("Immich stopped before the administrator could be registered.");
  await sleep(500);
}

const response = await fetch(`${URL}/auth/admin-sign-up`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email, password, name: "Admin" }),
});
process.kill(-server.pid, "SIGKILL");
await ended;
// 400 for an address Immich doesn't accept. Its answer isn't shown: it could repeat what was sent.
if (response.status !== 201) {
  stop(
    `Immich refused to register the administrator (${response.status}). Check the email address; if it is right, start the app again.`,
  );
}
console.log("OpsCrew: the administrator is registered; setup is closed.");
