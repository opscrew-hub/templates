import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { validateCatalog } from "../schema/src/index";
import { readTree } from "./read-tree";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Offered templates that stay root and need no capability, each with why. */
const ROOT_WITHOUT_CAPABILITIES: Record<string, string> = {
  vaultwarden: "it keeps running as root and owns every file it writes",
};

/**
 * OpsCrew drops every capability from an app's container. Root is then refused in folders of other
 * users and can't become one, so an image that starts as root to hand its data to its own user
 * never starts unless the template declares what it needs.
 */
it("an offered template leaves root in its Dockerfile, or declares the capabilities it needs", async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", "catalog/game-controls.yaml", "templates"]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const undeclared = result.templates
    .filter(({ template }) => template.stage === "available" && template.app?.capAdd === undefined)
    .filter(({ files }) => {
      // A template without a Dockerfile runs on a server without the app's container.
      if (files.Dockerfile === undefined) return false;
      const user = [...files.Dockerfile.matchAll(/^USER\s+(\S+)/gm)].at(-1)?.[1] ?? "root";
      return /^(root|0)(:|$)/.test(user);
    })
    .map(({ template }) => template.id);
  expect(undeclared).toEqual(Object.keys(ROOT_WITHOUT_CAPABILITIES));
}, 60_000);
