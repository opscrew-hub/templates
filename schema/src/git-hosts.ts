import type { Template } from "./template";

/** The Git hosts OpsCrew publishes a project to (`opscrew publish --to`, OpsCrew 0.2.18). */
export const GIT_HOSTS = ["github", "gitlab", "forgejo", "gitea"] as const;

/** One of {@link GIT_HOSTS}. */
export type GitHost = (typeof GIT_HOSTS)[number];

/**
 * What of a template doesn't work when its project is on a Git host other than GitHub, as plain
 * sentences to show before the repository is created. None today: from OpsCrew 0.2.18 on, the first
 * that deploys LinuxGSM games, every host's pipeline gives a game's agent its address and token,
 * with Docker (opscrew-hub/opscrew#595) and without it (opscrew-hub/opscrew#647, read on
 * 2026-12-26). A dashboard keeps asking, so a limit of a later host or template reaches it.
 */
export function gitHostLimits(_template: Template, _gitHost: GitHost): string[] {
  return [];
}
