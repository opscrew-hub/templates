/**
 * What a game template says about its game's read-only query, which OpsCrew's game server agent asks
 * for the player count while it answers `status` (`gameServer.agent.query` in `opscrew/plan.yaml`,
 * from core 0.2.18). The facts are in the template's `extensions.gamesrv` block, beside the agent's
 * `allowedActions`: earlier versions of this schema take any key there, and would refuse the whole
 * catalog over a new field anywhere else. A program that reads the block itself may be stricter.
 */
import { z } from "zod";
import { PortSchema } from "./smtp";

/** The query protocols the core's agent speaks (its `GAME_QUERY_PROTOCOLS`): Valve's A2S. */
export const GAME_QUERY_PROTOCOLS = ["a2s"] as const;

/** A query the game was verified to answer, by an official source. */
export const GameQuerySchema = z.strictObject({
  /** The protocol it answers. */
  protocol: z.enum(GAME_QUERY_PROTOCOLS),
  /**
   * The UDP port it answers on by default: in its container with Docker, on the server natively.
   * Left out when the game has no reliable default, so the owner names one. It publishes nothing:
   * only `ports` does.
   */
  port: PortSchema.optional(),
});
export type GameQuery = z.infer<typeof GameQuerySchema>;

/**
 * What is known of a game's query: {@link GameQuerySchema}, or `false` for a game verified to answer
 * none of {@link GAME_QUERY_PROTOCOLS}. A game without either is unknown.
 */
export const GameQueryFactSchema = z.union([z.literal(false), GameQuerySchema], {
  error:
    "must be `{ protocol: a2s, port: <its query port> }`, without `port` when the game has no reliable default, or `false` for a game verified to answer no protocol OpsCrew speaks; leave it out while unknown",
});
export type GameQueryFact = z.infer<typeof GameQueryFactSchema>;

/** Each game's fact by LinuxGSM shortname, for a template whose picker chooses the game. */
export const GameQueryFactsSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, {
    message: "must be a LinuxGSM shortname such as `armar`",
  }),
  GameQueryFactSchema,
);

/** The part of a template the facts and the agent's actions are read from. */
interface GameQueryTemplate {
  readonly runtime?: "docker" | "linuxgsm" | "mailcow" | undefined;
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
}

/**
 * What `template` says about its game's query: `extensions.gamesrv.query`, or for bare-metal
 * LinuxGSM the entry of the picked game, `shortname`, in `extensions.gamesrv.queries`. Undefined
 * when unknown.
 */
export function gameQueryFor(
  template: GameQueryTemplate,
  shortname?: string,
): GameQueryFact | undefined {
  const block = template.extensions?.gamesrv;
  if (template.runtime !== "linuxgsm") return GameQueryFactSchema.safeParse(block?.query).data;
  const facts = GameQueryFactsSchema.safeParse(block?.queries).data;
  return facts !== undefined && shortname !== undefined && Object.hasOwn(facts, shortname)
    ? facts[shortname]
    : undefined;
}

/** Whether `template`'s agent may answer `status`, without which the core refuses a query. */
export function gameAgentAllowsStatus(template: GameQueryTemplate): boolean {
  const actions = template.extensions?.gamesrv?.allowedActions;
  return Array.isArray(actions) && actions.includes("status");
}
