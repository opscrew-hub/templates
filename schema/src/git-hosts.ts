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
  readonly runtime?: "docker" | "linuxgsm" | undefined;
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
}

/**
 * What of `template` doesn't work when its project is on `gitHost`, as plain sentences to show
 * before the repository is created: empty when all of it does. None is a blocker, since the app
 * itself deploys. True from OpsCrew 0.2.18 on, the first that deploys LinuxGSM games.
 *
 * Only a game's agent depends on the host, because the deploy workflow hands it its credentials.
 * Read in OpsCrew's source on 2026-12-25 (commit e39eda3b4, before 0.2.18): on bare metal
 * `checkGameServerAgent` refuses every host but GitHub, and for a game in Docker the Forgejo and
 * Gitea workflows deliver them and create the agent's folders, while the GitLab pipeline
 * (`workflow/gitlab.ts`) does neither.
 */
export function gitHostLimits(template: GitHostTemplate, gitHost: GitHost): string[] {
  const actions = template.extensions?.gamesrv?.allowedActions;
  if (gitHost === "github" || !Array.isArray(actions) || actions.length === 0) return [];
  const name = NAMES[gitHost];
  if (template.runtime === "linuxgsm") {
    return [
      `On ${name} the game deploys, but its controls in the dashboard don't work: OpsCrew gives a LinuxGSM game's agent its credentials only with GitHub Actions, and refuses a plan with \`gameServer.agent\` on ${name}. Leave the agent off there, or put the project on GitHub.`,
    ];
  }
  if (gitHost !== "gitlab") return [];
  return [
    "On GitLab the game deploys, but its controls in the dashboard don't work: OpsCrew's GitLab pipeline doesn't give the game's agent its credentials or prepare its folders. Leave `gameServer.agent` off there, or put the project on GitHub, Forgejo or Gitea.",
  ];
}
