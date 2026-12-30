import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";
import { validateCatalog } from "../schema/src/index";
import { readTree } from "./read-tree";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * BotSrv's rules for its block, as `botsrvBlockSchema` in its `packages/core/src/block.ts` has them.
 * BotSrv leaves a bot whose block doesn't fit out of its page, so the catalog checks it first.
 */
const BotsrvBlock = z.strictObject({
  platform: z.enum([
    "discord",
    "telegram",
    "slack",
    "bluesky",
    "twitch",
    "matrix",
    "rocketchat",
    "mattermost",
    "zulip",
    "irc",
    "signal",
    "whatsapp",
    "generic",
  ]),
  framework: z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9@][A-Za-z0-9@/._-]*$/),
  runtime: z.enum(["python", "node", "go", "rust", "docker"]),
  archetype: z.enum([
    "outbound-gateway",
    "inbound-webhook",
    "stateful-session",
    "sidecar-gateway",
    "scheduled-autonomous",
  ]),
  singleInstance: z.boolean(),
  stopGracePeriodSeconds: z.int().min(1).max(300),
  restartPolicy: z.string().regex(/^on-failure:[1-5]$/),
  stdinOpen: z.boolean(),
  telemetryTier: z.union([z.literal(1), z.literal(2)]),
});

it("every bot has a block BotSrv reads, and an offered one needs nothing BotSrv can't do yet", async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", "catalog/game-controls.yaml", "templates"]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const bots = result.templates.filter(({ template }) => template.category === "bot");
  expect(bots.map(({ template }) => template.id).sort()).toEqual([
    "example-bot",
    "maubot",
    "sopel",
  ]);
  for (const { template } of bots) {
    const block = BotsrvBlock.safeParse(template.extensions?.botsrv);
    expect(block.error?.issues, template.id).toBeUndefined();
    if (template.stage !== "available") continue;
    // Offered bots run on OpsCrew's deploy as it is: no web process, no public port, no stdin, and
    // none of BotSrv's own actions until its task B123 ships them.
    expect(template.web, template.id).toBeUndefined();
    expect(template.ports, template.id).toBeUndefined();
    expect(block.data?.stdinOpen, template.id).toBe(false);
    expect(
      template.actions.filter((action) => action.startsWith("botsrv.")),
      template.id,
    ).toEqual([]);
  }
}, 60_000);
