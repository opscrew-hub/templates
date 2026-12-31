import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  blockers,
  type CatalogEntry,
  declaredApp,
  type Generation,
  generate,
  TemplateSchema,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567", coreVersion: "0.2.17" };
const PANEL =
  "ghcr.io/pterodactyl/panel@sha256:d51e724898d7dc67dabf4c0d9e805ae0146bb4cd539232bf993f8912e89bbae7";
const SECRETS = ["APP_KEY", "HASHIDS_SALT", "PANEL_ADMIN_PASSWORD", "REDIS_PASSWORD"];

let entry: CatalogEntry;
let generation: Generation;

function run(
  change: (inputs: Record<string, unknown>) => void = () => {},
  catalog: { commit: string; coreVersion?: string } = CATALOG,
): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, catalog);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/pterodactyl"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Pterodactyl template");
  entry = found;
  generation = run();
});

describe("the Pterodactyl template", () => {
  it("builds on the pinned official Panel image and runs without root", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile.match(/^FROM .*$/gm)).toEqual([`FROM ${PANEL}`]);
    expect(dockerfile.match(/^USER .*$/gm)).toEqual(["USER nginx"]);
    expect(dockerfile).toContain("WORKDIR /app\n");
    expect(declaredApp(generation.declared).app.capAdd).toBeUndefined();
  });

  it("declares the web process, MySQL, the worker, the scheduler and the release command", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8000,
      healthPath: "/opscrew-health.php",
      releaseCommand: "/usr/local/bin/opscrew-panel release",
      maxBodyMb: 100,
    });
    expect(declaredApp(generation.declared).services).toEqual([{ kind: "mysql", memoryMb: 512 }]);
    expect(declaredApp(generation.declared).processes.workers).toEqual([
      { name: "worker", command: "worker", memoryMb: 256, stopGraceSeconds: 90 },
      { name: "scheduler", command: "scheduler", memoryMb: 256 },
    ]);
    // Each command is one the starter entrypoint knows.
    const entrypoint = generation.files["opscrew-panel.sh"] ?? "";
    for (const part of ["web", "worker", "scheduler", "release"]) {
      expect(entrypoint).toContain(`\n  ${part})\n`);
    }
    expect(coreCheck(generation.declared, "0.2.17")).toEqual({ ok: true });
  });

  it("runs Redis as a private companion with its password from the vault", () => {
    const [cache, ...others] = declaredApp(generation.declared).companions ?? [];
    expect(others).toEqual([]);
    expect(cache).toMatchObject({ name: "cache", envFrom: ["REDIS_PASSWORD"] });
    expect(cache?.publicPorts).toBeUndefined();
    expect(cache?.command?.at(-1)).toContain('"$REDIS_PASSWORD"');
    expect(generation.files.Dockerfile).toContain("REDIS_HOST=cache ");
  });

  it("keeps uploads and Redis's data across deploys", () => {
    expect(declaredApp(generation.declared).storage).toMatchObject({
      volumes: [
        { name: "app", dir: "storage/app" },
        { name: "redis", dir: "redis" },
      ],
    });
    expect(declaredApp(generation.declared).companions?.[0]?.volumes).toEqual([
      { volume: "redis", target: "/app/redis" },
    ]);
  });

  it("names every credential as a secret reference and gives none a value", () => {
    expect(generation.generatedSecrets).toEqual(SECRETS);
    const secret = declaredApp(generation.declared)
      .app.env.filter((v) => v.secret)
      .map((v) => v.name);
    expect(secret.sort()).toEqual([...SECRETS, "MAIL_PASSWORD", "MAIL_USERNAME"].sort());
    expect(generation.variables).toEqual({
      APP_URL: "https://panel.example.com",
      APP_TIMEZONE: "UTC",
      PANEL_ADMIN_EMAIL: "admin@example.com",
      PANEL_ADMIN_USERNAME: "admin",
      RECAPTCHA_ENABLED: "true",
      PTERODACTYL_TELEMETRY_ENABLED: "false",
      MAIL_HOST: "smtp.example.com",
      MAIL_PORT: "587",
      MAIL_TLS: "starttls",
      MAIL_FROM_ADDRESS: "panel@example.com",
    });
  });

  it("takes the application key from the vault only, never making one up", () => {
    const entrypoint = generation.files["opscrew-panel.sh"] ?? "";
    expect(entrypoint).toContain('"${APP_KEY:?');
    expect(entrypoint).toContain('"${HASHIDS_SALT:?');
    expect(entrypoint).not.toMatch(/random|key:generate|set\s+-[a-z]*x/);
    // The image's own entrypoint, which makes up a key when none is given, doesn't run.
    expect(generation.files.Dockerfile).toContain('ENTRYPOINT ["/usr/local/bin/opscrew-panel"]');
    // The same inputs give the same output on a redeploy: nothing in it changes the key.
    expect(run().sha256).toBe(generation.sha256);
  });

  it("starts a stopped first install over, and leaves any other database as it is", () => {
    const release = (generation.files["opscrew-panel.sh"] ?? "").split("\n  release)\n")[1] ?? "";
    const steps = [
      "flock 9",
      "php opscrew-admin.php prepare",
      "php artisan migrate --seed --force --no-interaction",
      "exec php opscrew-admin.php administrator",
    ].map((step) => release.indexOf(step));
    expect(steps.every((at) => at >= 0)).toBe(true);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));

    const script = generation.files["opscrew-admin.php"] ?? "";
    const prepare = script.slice(
      script.indexOf("function prepare"),
      script.indexOf("function administrator"),
    );
    // Each check comes before anything is removed.
    const wipe = prepare.indexOf("Schema::dropAllTables()");
    const checks = [
      "if ($tables === [])",
      "! in_array(MARK, $tables, true)",
      "$used && onlyOurs()",
      "whereNotIn('author', SEEDED)",
      "DB::table($table)->exists()",
    ].map((check) => prepare.indexOf(check));
    expect(checks.every((at) => at >= 0 && at < wipe)).toBe(true);
  });

  it("removes the mark only once an administrator exists, and ends a failed step with 1", () => {
    const script = generation.files["opscrew-admin.php"] ?? "";
    const checked = script.indexOf("User::query()->where('root_admin', true)->exists()");
    expect(checked).toBeGreaterThan(script.indexOf("$users->create("));
    expect(script.indexOf("Schema::dropIfExists(MARK);")).toBeGreaterThan(checked);
    expect(script.slice(script.indexOf("catch (Throwable $exception)"))).toContain("exit(1);");
  });

  it("generates without SMTP", () => {
    const without = run((inputs) => {
      delete inputs.smtp;
    });
    expect(Object.keys(without.variables).filter((name) => name.startsWith("MAIL_"))).toEqual([]);
    expect(coreCheck(without.declared, "0.2.17")).toEqual({ ok: true });
  });

  it("has no blocker on OpsCrew 0.2.17, and names Redis and the folders on one before 0.2.15", () => {
    expect(generation.blockers).toEqual([]);
    const older = run(undefined, { commit: CATALOG.commit });
    expect(older.blockers.map((blocker) => blocker.code)).toEqual(["G4", "G6"]);
    expect(coreCheck(older.declared)).toEqual({ ok: true });
  });
});

// docs/pterodactyl.md, "Why the catalog can't deploy Wings": the catalog's own rules say no.
describe("Wings beside the Panel", () => {
  const withWings = (change: Record<string, unknown>) => ({
    ...entry.template,
    images: {
      ...entry.template.images,
      wings: {
        repository: "ghcr.io/pterodactyl/wings",
        tag: "v1.13.6",
        digest: `sha256:${"0".repeat(64)}`,
      },
    },
    ...change,
  });

  it("is a blocker as an image of its own", () => {
    const found = blockers(TemplateSchema.parse(withWings({})), entry.files, {
      coreVersion: "0.2.17",
    });
    expect(found).toMatchObject([{ code: "G6", images: ["wings"] }]);
  });

  it("is refused the Docker socket it needs", () => {
    const parsed = TemplateSchema.safeParse(
      withWings({
        workdir: "/",
        companions: [...(entry.template.companions ?? []), { image: "wings", memoryMb: 256 }],
        storage: [
          ...(entry.template.storage ?? []),
          { path: "/var/run/docker.sock", purpose: "Docker.", image: "wings" },
        ],
      }),
    );
    expect(parsed.error?.issues.map((issue) => issue.message).join("\n")).toContain(
      "the Docker socket",
    );
  });

  it("is refused the capabilities it needs", () => {
    expect(TemplateSchema.safeParse(withWings({ app: { capAdd: ["NET_ADMIN"] } })).success).toBe(
      false,
    );
  });
});
