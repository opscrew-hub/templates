import { describe, expect, it } from "vitest";
import { fixtureTree } from "../schema/src/__fixtures__/catalog";
import { generate, type PlanFragment, validateCatalog } from "../schema/src/index";
import { CORE_TAG, coreCheck, mergeIntoCorePlan } from "./core-check";

async function fixtureFragment(): Promise<PlanFragment> {
  const result = validateCatalog(await fixtureTree());
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  const [entry] = result.templates;
  if (entry === undefined) throw new Error("the fixture catalog has a template");
  const generated = generate(entry.template, entry.files, entry.sampleInputs, { commit: "test" });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems));
  return generated.generation.plan;
}

/** A fragment with a change no generation makes, as the core's schema sees it. */
// biome-ignore lint/suspicious/noExplicitAny: the tests break the fragment on purpose.
function broken(fragment: PlanFragment, change: (fragment: any) => void): PlanFragment {
  const copy = structuredClone(fragment);
  change(copy);
  return copy;
}

describe("coreCheck", () => {
  it("names the core's tag the copied files come from", () => {
    expect(CORE_TAG).toBe("v0.2.13");
  });

  it("passes the core's own fixture plan with an empty fragment", () => {
    expect(coreCheck({})).toEqual({ ok: true });
  });

  it("passes the fixture template's generated fragment", async () => {
    expect(coreCheck(await fixtureFragment())).toEqual({ ok: true });
  });

  it("fails a fragment with a field name the core doesn't have", async () => {
    const fragment = broken(await fixtureFragment(), (f) => {
      f.app.healthpath = f.app.healthPath;
    });
    const result = coreCheck(fragment);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems.join("\n")).toMatch(/app.*healthpath/);
  });

  it("fails a fragment with a service kind the core lacks", async () => {
    const fragment = broken(await fixtureFragment(), (f) => {
      f.services[0].kind = "cockroachdb";
    });
    const result = coreCheck(fragment);
    expect(result).toEqual({
      ok: false,
      problems: [
        expect.stringMatching(/^services\[0\]\.kind: must be one of .*"postgres".*"mariadb"/),
      ],
    });
  });

  it("explains a service whose kind the core has with the problems of that kind's form", async () => {
    const fragment = broken(await fixtureFragment(), (f) => {
      f.services[0].kind = "redis";
    });
    expect(coreCheck(fragment)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^services\[0\]\.options: .*expected object/)],
    });
  });

  it("fails a fragment with a value of the wrong type", async () => {
    const fragment = broken(await fixtureFragment(), (f) => {
      f.app.port = "8080";
    });
    expect(coreCheck(fragment)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^app\.port: /)],
    });
  });
});

describe("mergeIntoCorePlan", () => {
  it("replaces the core plan's sections the fragment has, merging objects one level deep", () => {
    const merged = mergeIntoCorePlan({
      app: { port: 8080 },
      services: [],
      storage: { files: { dir: "data" } },
    }) as Record<string, Record<string, unknown>>;
    expect(merged.app?.port).toBe(8080);
    expect(merged.app?.name).toBe("acme-web");
    expect(merged.services).toEqual([]);
    expect(merged.storage).toEqual({ files: { dir: "data" } });
    expect(merged.target?.provider).toBe("hetzner");
  });

  it("leaves the core's fixture unchanged for the next check", () => {
    mergeIntoCorePlan({ app: { port: 1 } });
    const merged = mergeIntoCorePlan({}) as { app: { port: number } };
    expect(merged.app.port).toBe(3000);
  });
});
