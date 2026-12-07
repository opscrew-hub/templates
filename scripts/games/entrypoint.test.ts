import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** The shared entrypoint the generator puts in every LinuxGSM game template. */
const SCRIPT = fileURLToPath(new URL("./opscrew-game-entrypoint.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/**
 * Stands in for LinuxGSM's entrypoint, `/app/entrypoint.sh`: logs each call (`start` when it has
 * no arguments) with the id applied at that moment, and ends an `update` with
 * `FAKE_UPDATE_STATUS`.
 */
const FAKE_LINUXGSM = [
  "#!/bin/bash",
  'call="$*"',
  'if [ -z "$call" ]; then call=start; fi',
  'applied=$(cat "$OPSCREW_GAME_ROOT/data/.opscrew-update-applied" 2>/dev/null)',
  'printf \'%s [applied: %s]\\n\' "$call" "$applied" >> "$OPSCREW_GAME_ROOT/calls.log"',
  'if [ "$call" = update ]; then exit "$FAKE_UPDATE_STATUS"; fi',
  "",
].join("\n");

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A container's root: LinuxGSM's stand-in, its data folder and, given one, the update request. */
function container(files: { request?: string; applied?: string } = {}): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "game-entrypoint-"));
  roots.push(root);
  mkdirSync(join(root, "app"));
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "app", "entrypoint.sh"), FAKE_LINUXGSM);
  if (files.request !== undefined) {
    mkdirSync(join(root, "opscrew-control"));
    writeFileSync(join(root, "opscrew-control", "update-request"), files.request);
  }
  if (files.applied !== undefined) {
    writeFileSync(join(root, "data", ".opscrew-update-applied"), files.applied);
  }
  return root;
}

/** Starts the container: runs the entrypoint, then reads what LinuxGSM was asked and recorded. */
function start(root: string, options: { updateStatus?: number; args?: string[] } = {}) {
  const result = spawnSync(SH, [SCRIPT, ...(options.args ?? [])], {
    encoding: "utf8",
    env: {
      ...process.env,
      OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
      FAKE_UPDATE_STATUS: String(options.updateStatus ?? 0),
    },
  });
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: (read(join(root, "calls.log")) ?? "").split("\n").filter((line) => line !== ""),
    applied: read(join(root, "data", ".opscrew-update-applied")),
  };
}

// Each case starts a shell or two, slow on Windows.
describe("the game templates' entrypoint", { timeout: 60_000 }, () => {
  it("starts the game without an update when there is no request", () => {
    const root = container();
    const started = start(root);
    expect(started).toMatchObject({ status: 0, calls: ["start [applied: ]"], applied: undefined });
    expect(started.output).toBe("");

    // The control folder is mounted, but no update was asked for yet.
    mkdirSync(join(root, "opscrew-control"));
    expect(start(root, { args: ["details"] })).toMatchObject({
      status: 0,
      calls: ["start [applied: ]", "details [applied: ]"],
      applied: undefined,
    });
  });

  it("runs LinuxGSM's update once for a new id, then records the id and starts the game", () => {
    const root = container({ request: "req-2026.12.07_1\n" });
    const started = start(root);
    expect(started).toMatchObject({
      status: 0,
      calls: ["update [applied: ]", "start [applied: req-2026.12.07_1]"],
      applied: "req-2026.12.07_1\n",
    });
    expect(started.output).toContain(
      "OpsCrew: running LinuxGSM's update for the update request req-2026.12.07_1",
    );

    const longest = `A${"b".repeat(127)}`;
    const next = container({ request: `${longest}\n`, applied: "req-2026.12.07_1\n" });
    expect(start(next)).toMatchObject({
      status: 0,
      calls: ["update [applied: req-2026.12.07_1]", `start [applied: ${longest}]`],
      applied: `${longest}\n`,
    });
  });

  it("doesn't update again for an id already applied", () => {
    const root = container({ request: "req-1\n" });
    start(root);
    const again = start(root);
    expect(again.calls).toEqual([
      "update [applied: ]",
      "start [applied: req-1]",
      "start [applied: req-1]",
    ]);
    expect(again).toMatchObject({ status: 0, applied: "req-1\n" });
    expect(again.output).toContain("the update request req-1 was applied already");
  });

  it("records the id even when the update fails, so a restart doesn't run it again", () => {
    const root = container({ request: "req-1\n" });
    const failed = start(root, { updateStatus: 7 });
    expect(failed).toMatchObject({
      status: 0,
      calls: ["update [applied: ]", "start [applied: req-1]"],
      applied: "req-1\n",
    });
    expect(failed.output).toContain("LinuxGSM's update failed (exit status 7)");
    expect(start(root).calls).toEqual([
      "update [applied: ]",
      "start [applied: req-1]",
      "start [applied: req-1]",
    ]);
  });

  it("ignores and logs an id that doesn't match the pattern, and never runs the file's text", () => {
    const injections = [
      '$(touch "$OPSCREW_GAME_ROOT/pwned")\n',
      '`touch "$OPSCREW_GAME_ROOT/pwned"`\n',
      'req-1; touch "$OPSCREW_GAME_ROOT/pwned"\n',
    ];
    const others = [
      "",
      "\n",
      ".req-1\n",
      "-req-1\n",
      "req 1\n",
      "req/1\n",
      "req-1\nreq-2\n",
      " req-1\n",
      `A${"b".repeat(128)}\n`,
      "req-é\n",
    ];
    for (const request of [...injections, ...others]) {
      const root = container({ request, applied: "req-0\n" });
      const started = start(root);
      expect(started, JSON.stringify(request)).toMatchObject({
        status: 0,
        calls: ["start [applied: req-0]"],
        applied: "req-0\n",
      });
      expect(started.output, JSON.stringify(request)).toContain(
        "OpsCrew: the update request doesn't hold a valid request id",
      );
      expect(existsSync(join(root, "pwned")), JSON.stringify(request)).toBe(false);
      if (injections.includes(request)) expect(started.output).not.toContain("touch");
    }
  });
});
