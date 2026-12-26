import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { OVERLAY_DIR } from "../generate";
import { OverlaySchema } from "../overlay";

const OVERLAYS = fileURLToPath(new URL(`../../../${OVERLAY_DIR}`, import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/** Every choice an overlay gives its game's start step. */
const choices = readdirSync(OVERLAYS)
  .filter((name) => name.endsWith(".yaml"))
  .flatMap((name) => {
    const overlay = OverlaySchema.parse(parse(readFileSync(`${OVERLAYS}/${name}`, "utf8")));
    return overlay.choices.map((choice) => ({ ...choice, game: basename(name, ".yaml") }));
  });

// Each case starts a shell, slow on Windows.
describe.each(choices)("$game's choice $env", { timeout: 60_000 }, ({ game, env, values }) => {
  const script = fileURLToPath(new URL(`./${game}.sh`, import.meta.url));
  /** The start step with `value`; the stand-in game prints its arguments. */
  const run = (value: string, ...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(SH, [script, ...args], {
      env: { ...process.env, [env]: value, OPSCREW_GAME_ROOT: "/no-such-folder" },
      encoding: "utf8",
    });
    return { status, stdout, stderr };
  };
  const [first = ""] = values;

  it.each([
    "other",
    first.toUpperCase(),
    `${first} -other`,
    `${first}\n-other`,
    ` ${first}`,
    `${first};echo -other`,
    "$(echo -other)",
    "*",
    "-other",
  ])("refuses %j before the container's start and before the game's", (value) => {
    for (const args of [[], ["--launch-game", "echo", "game"]]) {
      const { status, stdout, stderr } = run(value, ...args);
      expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
      expect(stderr).toMatch(/^OpsCrew: .+ doesn't start: .+\n$/);
      expect(stderr).toContain(`${env} has to be ${values.join(" or ")}.`);
      expect(stderr).not.toContain("-other");
    }
  });

  it.each(values)("takes %s", (value) => {
    expect(run(value, "--launch-game", "echo", "game")).toMatchObject({ status: 0, stderr: "" });
  });
});

it("has a choice to check", () => expect(choices).not.toEqual([]));
