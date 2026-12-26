import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CatalogEntry, validateCatalog } from "../schema/src/index";
import { readTree } from "./read-tree";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GIT_SH = "C:\\Program Files\\Git\\bin\\sh.exe";
const SH = process.platform === "win32" && existsSync(GIT_SH) ? GIT_SH : "sh";

/**
 * An image's entrypoint that runs any command it is given (Forgejo's). Every other one is missing
 * in this test, so a script of ours that leaves the release command to it fails.
 */
const RUNS_ANY_COMMAND = "/usr/local/bin/docker-entrypoint.sh";

let entries: CatalogEntry[] = [];
let dir = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "release-commands-")).replaceAll("\\", "/");
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "catalog", "templates"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entries = result.templates.filter(
    ({ template }) =>
      template.releaseCommand !== undefined && template.targets.includes("portainer"),
  );
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The starter file its Dockerfile makes the entrypoint; undefined when that is the image's own. */
function ownEntrypoint({ files }: CatalogEntry): string | undefined {
  const line = files.Dockerfile?.match(/^ENTRYPOINT (\[.*\])$/m)?.[1] ?? "[]";
  const name = (JSON.parse(line) as string[])
    .find((word) => word.startsWith("/usr/local/bin/opscrew-"))
    ?.split("/")
    .at(-1);
  return name === undefined || name in files ? name : `${name}.sh`;
}

/** Starts the template's entrypoint with `args`, its scripts and the programs they use in `dir`. */
function start({ template, files }: CatalogEntry, entrypoint: string, args: string[]) {
  const home = `${dir}/${template.id}`;
  mkdirSync(`${home}/bin`, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    if (!name.endsWith(".sh")) continue;
    const here = body
      .replaceAll("/usr/local/bin/opscrew-", `${home}/opscrew-`)
      .replaceAll(RUNS_ANY_COMMAND, `${home}/bin/any-command`)
      .replace(/^cd \/app$/m, `cd "${home}"`);
    writeFileSync(`${home}/${name}`, here);
  }
  const program = (name: string, body: string) =>
    writeFileSync(`${home}/bin/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  for (const name of ["php", "python3", "mkdir"]) program(name, "exit 0");
  program("any-command", 'exec "$@"');
  program("release-program", 'echo "ran $*"');
  return spawnSync(
    SH,
    ["-c", 'PATH="$PWD/bin:$PATH" exec sh "$@"', "--", `${home}/${entrypoint}`, ...args],
    {
      cwd: home,
      encoding: "utf8",
      env: { ...process.env, APP_KEY: "x", HASHIDS_SALT: "x" },
    },
  );
}

// A server runs the release command as the container's arguments, a Portainer stack inside `sh -c`.
describe("the release command of every template for a Portainer", () => {
  it("names a program by its full path", () => {
    expect(entries.length).toBeGreaterThan(0);
    const wrong = entries.filter(({ template }) => !template.releaseCommand?.startsWith("/"));
    expect(wrong.map(({ template }) => template.id)).toEqual([]);
  });

  it("runs as it is through the template's own entrypoint, in both forms", () => {
    const wrong: string[] = [];
    for (const entry of entries) {
      const entrypoint = ownEntrypoint(entry);
      if (entrypoint === undefined) continue;
      for (const args of [
        ["/bin/sh", "bin/release-program", "now"],
        ["sh", "-c", "release-program now"],
      ]) {
        const { stdout, stderr } = start(entry, entrypoint, args);
        if (stdout !== "ran now\n")
          wrong.push(`${entry.template.id} ${args[0]}: ${stdout}${stderr}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});
