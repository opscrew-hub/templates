// OpsCrew's release command for Stalwart: does the server's first setup, which Stalwart's own setup
// page would ask for, before the app starts. After that it changes nothing. It never prints a
// password.
//
// It starts Stalwart twice, on 127.0.0.1 only, with an administrator that lasts as long as it runs:
// 1. in setup mode: the host name, the mail domain, DKIM keys and a log to the container's output;
// 2. in recovery mode: how to read a visitor's address behind OpsCrew's proxies, the
//    administrator's password from OpsCrew's vault, and the password of the figures' exporter.
//
// The file `opscrew-setup` is there while the setup runs, and set only in an empty data folder. A
// release that finds it moves the files of a stopped setup aside and starts over.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const DATA = "/var/lib/stalwart";
const MARK = "opscrew-setup";
const LOCK = ".opscrew-setup.lock";
const URL = "http://127.0.0.1:8080";
// OpsCrew's edge sets X-Forwarded-For to the visitor's address and drops what a visitor sent;
// kamal-proxy adds the edge's own. So the visitor's is the second from the right.
const PROXIES = 2;

class Refused extends Error {}

const { env } = process;
const need = (name) => {
  if (!env[name]) throw new Refused(`${name} is empty. Set it, then deploy again.`);
  return env[name];
};

const temporary = randomBytes(24).toString("hex");
const login = `Basic ${Buffer.from(`setup:${temporary}`).toString("base64")}`;
let server;

async function start(mode) {
  const settings = { ...env, ...mode, STALWART_RECOVERY_MODE_BIND: "127.0.0.1" };
  settings.STALWART_RECOVERY_ADMIN = `setup:${temporary}`;
  for (const name of [
    "OPSCREW_MAIL_AGENT_TOKEN",
    "OPSCREW_MAIL_STALWART_KEY",
    "STALWART_ADMIN_PASSWORD",
  ])
    delete settings[name];
  server = spawn("/usr/local/bin/stalwart", ["--config", "/etc/stalwart/config.json"], {
    env: settings,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const started = server;
  server.ended = new Promise((done) => server.once("close", done).once("error", done)).then(() => {
    started.gone = true;
  });
  for (let second = 0; second < 120 && !server.gone; second++) {
    const answer = await fetch(`${URL}/healthz/live`, { signal: AbortSignal.timeout(5000) }).catch(
      () => undefined,
    );
    if (answer?.ok) return;
    await sleep(1000);
  }
  throw new Refused("Stalwart didn't start for its setup. Its own lines above say why.");
}

async function stop() {
  if (server === undefined) return;
  const limit = setTimeout(() => server.kill("SIGKILL"), 30_000);
  server.kill("SIGTERM");
  await server.ended;
  clearTimeout(limit);
  server = undefined;
}

/** One call of Stalwart's API; `what` says what failed. */
async function call(what, method, args) {
  const answer = await fetch(`${URL}/jmap`, {
    method: "POST",
    headers: { authorization: login, "content-type": "application/json" },
    body: JSON.stringify({
      using: ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
      methodCalls: [[method, { accountId: "singleton", ...args }, "0"]],
    }),
    signal: AbortSignal.timeout(60_000),
  }).catch((error) => {
    throw new Refused(`Stalwart gave no answer for ${what} (${error.name}). Deploy again.`);
  });
  const [name, result] = (await answer.json().catch(() => ({}))).methodResponses?.[0] ?? [];
  const problem = result?.notUpdated && Object.values(result.notUpdated)[0];
  if (name !== method || problem) {
    const reason = problem?.description ?? problem?.type ?? result?.type ?? `HTTP ${answer.status}`;
    throw new Refused(`Stalwart refused ${what}: ${reason}`);
  }
  return result;
}

/** A secret that Stalwart reads from its own environment. */
const fromEnvironment = (variableName) => ({ "@type": "EnvironmentVariable", variableName });

const change = (what, type, value) => call(what, `x:${type}/set`, { update: { singleton: value } });

async function setUp() {
  mkdirSync(DATA, { recursive: true });
  const found = readdirSync(DATA).filter((name) => name !== LOCK);
  if (!found.includes(MARK) && found.includes("config.json")) {
    console.log("Stalwart is already set up.");
    return;
  }

  const hostname = need("STALWART_HOSTNAME").toLowerCase();
  const domain = need("OPSCREW_MAIL_DOMAIN").toLowerCase();
  const password = need("STALWART_ADMIN_PASSWORD");
  const exporterUser = need("OPSCREW_MAIL_METRICS_USER");
  need("OPSCREW_MAIL_METRICS_PASS");

  if (found.includes(MARK)) {
    const left = found.filter((name) => name !== MARK && !name.startsWith("stopped-setup-"));
    if (left.length > 0) {
      const aside = `${DATA}/stopped-setup-${Date.now()}`;
      mkdirSync(aside);
      for (const name of left) renameSync(`${DATA}/${name}`, `${aside}/${name}`);
      console.log(`A setup stopped before its end; starting over. Its files are in ${aside}.`);
    }
  } else if (found.length > 0) {
    throw new Refused(
      `${DATA} holds files but no config.json, so nothing was changed. Restore a snapshot, or empty the folder for a new server.`,
    );
  }
  writeFileSync(`${DATA}/${MARK}`, "");

  await start({ STALWART_RECOVERY_MODE: "false" });
  // The proxy holds ports 80 and 443, so Stalwart can get a certificate only through a DNS
  // provider, which the owner connects later.
  await change("the first settings", "Bootstrap", {
    defaultHostname: hostname,
    defaultDomain: domain,
    requestTlsCertificate: false,
    generateDkimKeys: true,
    tracer: { "@type": "Stdout", enable: true, level: "info", ansi: false, multiline: false },
  });
  await stop();

  await start({ STALWART_RECOVERY_MODE: "true" });
  await change("the visitors' address", "Http", {
    clientIpSource: "xForwardedFor",
    forwardedHops: PROXIES,
  });
  await change("the figures' exporter", "Metrics", {
    prometheus: {
      "@type": "Enabled",
      authUsername: exporterUser,
      authSecret: fromEnvironment("OPSCREW_MAIL_METRICS_PASS"),
    },
  });
  const { ids } = await call("the list of accounts", "x:Account/query", {});
  if (ids?.length !== 1) throw new Refused("Stalwart's setup made no administrator.");
  await call("the administrator's password", "x:Account/set", {
    update: { [ids[0]]: { "credentials/0/secret": password } },
  });
  await stop();
  rmSync(`${DATA}/${MARK}`);
  console.log(`Stalwart is set up. Its administrator is admin@${domain}.`);
}

try {
  await setUp();
} catch (error) {
  // Another error's message could hold a value, so only its name is shown.
  console.error(
    `error: ${error instanceof Refused ? error.message : `The setup stopped (${error?.code ?? error?.name}).`}`,
  );
  process.exitCode = 1;
} finally {
  await stop();
}
