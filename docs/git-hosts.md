# Templates on GitHub, GitLab, Forgejo and Gitea

A template's output is the same on every Git host: the starter files and `opscrew/declared.yaml`
hold no workflow, runner label, CI secret, branch name or project link. OpsCrew writes the
deploy workflow for the host your repository is on, when it provisions the app.

## Publishing a project

From the project's folder, with OpsCrew 0.2.18 or later:

| Host | Command |
|---|---|
| GitHub | `npx opscrew publish --to github` |
| GitLab | `npx opscrew publish --to gitlab`, with `--host git.example.com` for your own |
| Forgejo | `npx opscrew publish --to forgejo`, with `--host git.example.com` for your own |
| Gitea | `npx opscrew publish --to gitea`, with `--host git.example.com` for your own |

It creates a private repository, after showing you each file it would send
([OpsCrew's guide](https://github.com/opscrew-hub/opscrew/blob/main/docs/guide/publish.md)). With
an older OpsCrew, create the repository yourself and push to it. The guides for
[GitLab](https://github.com/opscrew-hub/opscrew/blob/main/docs/guide/gitlab.md),
[Forgejo](https://github.com/opscrew-hub/opscrew/blob/main/docs/guide/forgejo.md) and
[Gitea](https://github.com/opscrew-hub/opscrew/blob/main/docs/guide/gitea.md) say how to set up the
deploy there, also on a runner of your own.

## What depends on the host

Nothing in a template does. The deploy workflow gives a game's agent, which the dashboard's controls
use, its address and token on every host, for a game in Docker (`game-*`) and for a LinuxGSM game on
Linux itself. Read in OpsCrew's source on 2026-12-26, before 0.2.18. A LinuxGSM game needs 0.2.18,
on every host.

`gitHostLimits(template, gitHost)` returns what doesn't work on a host as sentences, so a dashboard
can show them before it creates a repository: none today. `generate` takes the same `gitHost` beside
the catalog's commit, and its output is the same for each.

## Secrets

The output never holds a secret's value: `generatedSecrets` and `agentSecrets` only name them, and
`variables` holds plain settings. This is the same on every host.
