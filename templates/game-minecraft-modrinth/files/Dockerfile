# Native Minecraft Java Edition (Modrinth Modpack) image on `itzg/minecraft-server`, pinned by its
# multi-arch OCI index digest, with OpsCrew's game agent and GameSrv's modpack/loader start step.
FROM {{image:app}}

# The game agent's folder, readable by every user, and `libatomic1`, which the official Node binary
# links (template.yaml's [node-image]), from the image's own distribution.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/opscrew-game-agent

# The one Node binary the game agent runs on, from the official Node.js image ([node-image]), and
# the agent ([agent]), in their own folder, owned by root and read-only to the game's user.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-game-agent/node
COPY --chown=root:root --chmod=0644 opscrew-game-agent.mjs /opt/opscrew-game-agent/opscrew-game-agent.mjs

COPY --chown=root:root --chmod=0755 opscrew-game-entrypoint.sh /usr/local/bin/

# GameSrv's modpack, mod, and loader install script: `opscrew-game-entrypoint.sh` runs it with
# `start` before `/image/scripts/start`, and `itzg/minecraft-server` runs it again with no
# arguments as `PRE_START_SCRIPT` after dropping to `minecraft`. Owned by root and outside `/data`,
# so neither the game nor a mod can change it.
COPY --chown=root:root --chmod=0755 gamesrv-mods.sh /opt/gamesrv/mods.sh

# Workers pass their own command arguments, which `opscrew-game-entrypoint.sh` hands straight to
# `exec "$@"` with no `chown` or `gosu` ([core-mounts]). With no arguments, it starts the game.
ENTRYPOINT ["/usr/local/bin/opscrew-game-entrypoint.sh"]
CMD []
# OpsCrew keeps `storage` (`/data`) relative to the last stage's `WORKDIR` (`data` under `/`).
# `itzg/minecraft-server`'s `scripts/start-configuration` line 161 (at commit
# `2ad126f9cd9cabe39ae4c1f8b272b0cc712f9d5b`) explicitly runs `cd /data || exit 1`.
WORKDIR /
