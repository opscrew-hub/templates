/** The Git hosts OpsCrew publishes a project to (`opscrew publish --to`, OpsCrew 0.2.18). */
export const GIT_HOSTS = ["github", "gitlab", "forgejo", "gitea"] as const;

/** One of {@link GIT_HOSTS}. */
export type GitHost = (typeof GIT_HOSTS)[number];

const NAMES: Record<GitHost, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  forgejo: "Forgejo",
  gitea: "Gitea",
};

/** The part of a template the limits are read from. */
interface GitHostTemplate {
  readonly runtime?: "docker" | "linuxgsm" | "mailcow" | undefined;
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
}

/**
 * What of `template` doesn't work when its project is on `gitHost`, as plain sentences to show
 * before the repository is created: empty when all of it does. None is a blocker, since the app
 * itself deploys. True from OpsCrew 0.2.18 on, the first that deploys LinuxGSM games.
 *
 * Only a LinuxGSM game's agent depends on the host, because the deploy workflow hands it its
 * credentials: OpsCrew's `checkGameServerAgent` refuses every host but GitHub on bare metal. For a
 * game in Docker every host's pipeline delivers them since opscrew-hub/opscrew#595 (read on
 * 2026-12-25, before 0.2.18).
 */
export function gitHostLimits(template: GitHostTemplate, gitHost: GitHost): string[] {
  const actions = template.extensions?.gamesrv?.allowedActions;
  if (gitHost === "github" || template.runtime !== "linuxgsm") return [];
  if (!Array.isArray(actions) || actions.length === 0) return [];
  const name = NAMES[gitHost];
  return [
    `On ${name} the game deploys, but its controls in the dashboard don't work: OpsCrew gives a LinuxGSM game's agent its credentials only with GitHub Actions, and refuses a plan with \`gameServer.agent\` on ${name}. Leave the agent off there, or put the project on GitHub.`,
  ];
}
