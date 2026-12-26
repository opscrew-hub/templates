// n8n's release step, run as the database login that owns the tables. It migrates the database,
// lets the running app's login make tables, and claims the instance's owner once.
//
// The version before still serves while this runs. A second full n8n beside it would mark its running
// executions as crashed and start every schedule twice, so n8n itself starts here only while there is
// no owner yet, bound to 127.0.0.1. After `n8n user-management:reset` there is none again: the next
// release then does run one beside the version that serves.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const env = process.env;
const port = env.N8N_BOOTSTRAP_PORT || "5678";
const baseUrl = env.N8N_BOOTSTRAP_URL || `http://127.0.0.1:${port}`;
const startSeconds = Number(env.N8N_BOOTSTRAP_WAIT_SECONDS || "300");
const n8nBin = env.N8N_BIN || "n8n";
const n8nArgs = env.N8N_BOOTSTRAP_ARG ? [env.N8N_BOOTSTRAP_ARG] : [];
// n8n's own PostgreSQL client.
const { Client } = createRequire(
  `${env.N8N_PACKAGE_DIR || "/usr/local/lib/node_modules/n8n"}/package.json`,
)("pg");

// The hourly figures of Insights are made in a temporary table, and n8n makes a table for each of its
// data tables.
const GRANT = `
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
    EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO app_runtime', current_database());
    GRANT CREATE ON SCHEMA public TO app_runtime;
  END IF;
END $$`;

// As n8n's own check: PersonRepository.hasClaimedInstanceOwner().
const HAS_OWNER = `
SELECT EXISTS (
  SELECT FROM "user" WHERE "roleSlug" = 'global:owner'
    AND ("lastActiveAt" IS NOT NULL OR "password" IS NOT NULL)
) AS claimed`;

/** Starts n8n and keeps the end of what it writes, for when it fails. */
function startN8n(args, extra = {}) {
  const child = spawn(n8nBin, [...n8nArgs, ...args], {
    env: { ...env, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const keep = (chunk) => {
    output += chunk;
    // Cut at a line's start, so that no half of a secret is left there.
    if (output.length > 20_000) output = output.slice(-20_000).replace(/^.*\n/, "");
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const run = { child, code: undefined, output: () => withoutSecrets(output) };
  run.ended = new Promise((resolve) => {
    child.on("error", (error) => {
      keep(error.message);
      run.code = 1;
      resolve();
    });
    child.on("close", (code) => {
      run.code = code ?? 1;
      resolve();
    });
  });
  return run;
}

/** `text`'s last lines, with every secret of this environment replaced, also as part of a URL or of
 * JSON. */
function withoutSecrets(text) {
  let clean = text;
  for (const [name, value] of Object.entries(env))
    if (value && value.length > 3 && /PASS|SECRET|KEY|TOKEN|DATABASE_URL/.test(name))
      for (const form of [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)])
        clean = clean.replaceAll(form, "***");
  return clean.trim().split("\n").slice(-40).join("\n");
}

function fail(message, run) {
  throw new Error(`${message}. n8n wrote:\n${run.output()}`);
}

/** Every n8n command migrates first; this one then only reads, and starts nothing. It loads every
 * workflow, so thousands of large ones need that much more memory. No time limit: a large
 * database's migration must not be cut off. */
async function migrate() {
  const run = startN8n(["list:workflow", "--onlyId"]);
  await run.ended;
  if (run.code !== 0) fail("n8n could not migrate the database", run);
}

async function grantAndFindOwner() {
  const client = new Client({
    host: env.DB_POSTGRESDB_HOST,
    port: Number(env.DB_POSTGRESDB_PORT),
    database: env.DB_POSTGRESDB_DATABASE,
    user: env.DB_POSTGRESDB_USER,
    password: env.DB_POSTGRESDB_PASSWORD,
    connectionTimeoutMillis: 30_000,
  });
  await client.connect();
  try {
    await client.query(GRANT);
    return (await client.query(HAS_OWNER)).rows[0].claimed;
  } finally {
    await client.end();
  }
}

// n8n's columns take 32 characters, and PostgreSQL refuses a longer name.
const ownerName = (name) => [...name.trim()].slice(0, 32).join("").trim();

async function claimOwner() {
  const owner = {
    email: (env.N8N_OWNER_EMAIL || "").trim(),
    firstName: ownerName(env.N8N_OWNER_FIRST_NAME || "Admin"),
    lastName: ownerName(env.N8N_OWNER_LAST_NAME || "Owner"),
  };
  if (!owner.email) throw new Error("N8N_OWNER_EMAIL must be set for the first deploy");
  if (!env.N8N_OWNER_PASSWORD)
    throw new Error("N8N_OWNER_PASSWORD must be set for the first deploy");

  const run = startN8n([], { N8N_LISTEN_ADDRESS: "127.0.0.1", N8N_PORT: port });
  try {
    const deadline = Date.now() + startSeconds * 1000;
    while (!(await isReady())) {
      if (run.code !== undefined) fail("n8n stopped while it started", run);
      if (Date.now() > deadline) fail(`n8n did not start within ${startSeconds} seconds`, run);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const answer = await fetch(`${baseUrl}/rest/owner/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...owner, password: env.N8N_OWNER_PASSWORD }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!answer.ok)
      throw new Error(
        `n8n refused the owner's details (status ${answer.status}). The password needs 8 to 64 characters, an uppercase letter and a digit`,
      );
  } finally {
    run.child.kill("SIGTERM");
    const timer = setTimeout(() => run.child.kill("SIGKILL"), 30_000);
    await run.ended;
    clearTimeout(timer);
  }
}

async function isReady() {
  try {
    const signal = AbortSignal.timeout(5000);
    return (await fetch(`${baseUrl}/healthz/readiness`, { signal })).ok;
  } catch {
    return false;
  }
}

try {
  await migrate();
  if (await grantAndFindOwner()) {
    console.log("The database is migrated, and n8n already has its owner.");
  } else {
    await claimOwner();
    console.log("The database is migrated, and n8n's owner is set up.");
  }
} catch (error) {
  console.error(`error: ${withoutSecrets(error.message)}`);
  process.exit(1);
}
