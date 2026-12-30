import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CatalogEntry,
  declaredApp,
  type Generation,
  type GenerationInputs,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "docker.io/sopelirc/sopel@sha256:aaac80db06af2edf17e79a53a3321f09823f9521598c2930f2b320fb71da8f0e";

let entry: CatalogEntry;
let generation: Generation;

function generated(inputs: GenerationInputs, coreVersion?: string): Generation {
  const result = generate(entry.template, entry.files, inputs, {
    ...CATALOG,
    ...(coreVersion !== undefined && { coreVersion }),
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  return result.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/sopel"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has Sopel");
  entry = found;
  generation = generated(entry.sampleInputs);
});

describe("the Sopel template", () => {
  it("is offered for a server only: OpsCrew runs no app without `web` in a Portainer", () => {
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("bot");
    expect(entry.template.web).toBeUndefined();
    expect(entry.template.ports).toBeUndefined();
    expect(entry.template.targets).toEqual(["server"]);
  });

  it("runs the pinned index digest as the image's own user, with no capability", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}\n`);
    expect(dockerfile).toMatch(/^USER sopel$/m);
    expect(entry.template.app?.capAdd).toBeUndefined();
  });

  it("says that it needs an amd64 server, since the image has no other platform", () => {
    expect(entry.template.summary).toMatch(/amd64/);
  });

  it("keeps the bot's folder, copied only while the bot is stopped from OpsCrew 0.2.18 on", () => {
    const storage = (coreVersion: string) =>
      declaredApp(generated(entry.sampleInputs, coreVersion).declared).storage;
    const volume = { name: expect.any(String), dir: ".sopel", purpose: expect.any(String) };
    expect(storage("0.2.17")).toEqual({ volumes: [volume] });
    expect(storage("0.2.18")).toEqual({ volumes: [{ ...volume, snapshot: "stopped" }] });
  });

  it("hands Sopel its settings as variables", () => {
    expect(generation.variables).toEqual({
      SOPEL_CORE_NICK: "examplebot",
      SOPEL_CORE_HOST: "irc.example.com",
      SOPEL_CORE_CHANNELS: "#example,#example-help",
      SOPEL_CORE_OWNER: "exampleowner",
      SOPEL_CORE_PORT: "6697",
      SOPEL_CORE_USE_SSL: "true",
      SOPEL_LOGIN: "nickserv",
    });
  });

  it("takes the bot's password only as an optional secret", () => {
    expect(entry.template.secrets).toEqual([
      expect.objectContaining({
        env: "SOPEL_CORE_AUTH_PASSWORD",
        source: "user",
        optional: true,
      }),
    ]);
  });

  it("never starts the setup wizard, which needs a terminal", () => {
    const start = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(start).toContain("default.cfg");
    expect(start).toMatch(/exec \/home\/sopel\/\.local\/bin\/sopel start\n$/);
    expect(start).not.toContain("configure");
  });

  it("starts beside a killed bot's pid file, and logs in only with a password, as the bot's own nickname", () => {
    const start = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(start).toMatch(/^rm -f "\$data\/sopel\.pid"$/m);
    expect(start).toMatch(
      /^if \[ -z "\$\{SOPEL_CORE_AUTH_PASSWORD:-\}" \]; then\n {2}unset SOPEL_CORE_AUTH_PASSWORD$/m,
    );
    expect(start).toMatch(/^ {2}export SOPEL_CORE_AUTH_USERNAME="\$SOPEL_CORE_NICK"$/m);
  });

  it("gives the bot's code to root, so the bot changes only its data", () => {
    expect(generation.files.Dockerfile).toMatch(
      /^RUN chown root:root \/home\/sopel && chown -R root:root \/home\/sopel\/\.local$/m,
    );
  });

  it("passes the core check with no blockers", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
    expect(generation.blockers).toEqual([]);
    expect(declaredApp(generation.declared).app).not.toHaveProperty("port");
  });
});
