// Idempotent localhost bootstrap for n8n.
// Starts n8n bound to 127.0.0.1, waits for `/healthz/readiness` (DB connected + migrated),
// checks `GET /rest/settings` for `userManagement.showSetupOnFirstLoad`, and promotes the initial
// owner once via `POST /rest/owner/setup` without logging or passing secrets in process arguments.
import { spawn } from "node:child_process";

const port = process.env.N8N_BOOTSTRAP_PORT || "5678";
const baseUrl = process.env.N8N_BOOTSTRAP_URL || `http://127.0.0.1:${port}`;
// The first start makes every table: a minute on a busy machine, longer on a small server.
const waitSeconds = Number(process.env.N8N_BOOTSTRAP_WAIT_SECONDS || "300");
const n8nBin = process.env.N8N_BIN || "n8n";
const n8nArgs = process.env.N8N_BOOTSTRAP_ARG ? [process.env.N8N_BOOTSTRAP_ARG] : [];

const ownerEmail = (process.env.N8N_OWNER_EMAIL || "").trim();
const ownerFirstName = (process.env.N8N_OWNER_FIRST_NAME || "Admin").trim();
const ownerLastName = (process.env.N8N_OWNER_LAST_NAME || "Owner").trim();
const ownerSecret = process.env.N8N_OWNER_PASSWORD || "";

if (!ownerEmail) {
  console.error("error: N8N_OWNER_EMAIL must be set");
  process.exit(1);
}
if (!ownerSecret) {
  console.error("error: N8N_OWNER_PASSWORD must be set");
  process.exit(1);
}

const child = spawn(n8nBin, n8nArgs, {
  env: {
    ...process.env,
    N8N_LISTEN_ADDRESS: "127.0.0.1",
    N8N_PORT: port,
  },
  stdio: "ignore",
});

let childExited = false;
child.on("exit", () => {
  childExited = true;
});

async function stopChild() {
  if (childExited) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!childExited) child.kill("SIGKILL");
      resolve();
    }, 30_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitForReady() {
  for (let attempt = 0; attempt < waitSeconds; attempt++) {
    if (childExited) {
      throw new Error("n8n exited before /healthz/readiness answered 200");
    }
    try {
      const res = await fetch(`${baseUrl}/healthz/readiness`);
      if (res.ok) return;
    } catch {
      // Still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`n8n did not answer /healthz/readiness within ${waitSeconds}s`);
}

try {
  await waitForReady();

  const settingsRes = await fetch(`${baseUrl}/rest/settings`);
  if (!settingsRes.ok) {
    throw new Error(`GET /rest/settings failed with status ${settingsRes.status}`);
  }
  const settingsBody = await settingsRes.json();
  const needsSetup = settingsBody?.data?.userManagement?.showSetupOnFirstLoad;

  if (needsSetup === false) {
    console.log("n8n instance owner already configured; migrations complete.");
  } else {
    const payload = {
      email: ownerEmail,
      firstName: ownerFirstName,
      lastName: ownerLastName,
    };
    payload.password = ownerSecret;
    const setupRes = await fetch(`${baseUrl}/rest/owner/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!setupRes.ok) {
      throw new Error(
        `POST /rest/owner/setup failed with status ${setupRes.status} (check N8N_OWNER_PASSWORD meets 8-64 chars with at least 1 uppercase letter and 1 digit)`,
      );
    }
    console.log(`Completed initial n8n owner setup for ${ownerEmail}`);
  }
} finally {
  await stopChild();
}
