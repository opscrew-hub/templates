# Native Minecraft Java Edition (CurseForge Modpack) image on `itzg/minecraft-server`, pinned by its
# multi-arch OCI index digest, with OpsCrew's game agent and the modpack's install step.
FROM {{image:app}}

# The game agent's folder and the pack step's, readable by every user (a folder that `COPY --chmod`
# makes gets the file's mode, which lets nobody but root in), and `libatomic1`, which the official
# Node binary links (template.yaml's [node-image]), from the image's own distribution.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/opscrew-game-agent /opt/opscrew-minecraft

# The one Node binary the game agent runs on, from the official Node.js image ([node-image]), and
# the agent ([agent]), in their own folder, owned by root and read-only to the game's user.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-game-agent/node
COPY --chown=root:root --chmod=0644 opscrew-game-agent.mjs /opt/opscrew-game-agent/opscrew-game-agent.mjs

COPY --chown=root:root --chmod=0755 opscrew-game-entrypoint.sh /usr/local/bin/

# What installs the modpack, and GameSrv's script for further mods: `opscrew-game-entrypoint.sh` runs
# the first, then the second with `start`, which starts the image. Both are owned by root and outside
# `/data`, so neither the game nor a mod can change them.
COPY --chown=root:root --chmod=0644 opscrew-minecraft-pack.mjs /opt/opscrew-minecraft/opscrew-minecraft-pack.mjs
COPY --chown=root:root --chmod=0755 gamesrv-mods.sh /opt/gamesrv/mods.sh

# Workers pass their own command arguments, which `opscrew-game-entrypoint.sh` hands straight to
# `exec "$@"` ([core-mounts]). With no arguments, it starts the game.
ENTRYPOINT ["/usr/local/bin/opscrew-game-entrypoint.sh"]
CMD []
# OpsCrew keeps `storage` (`/data`) relative to the last stage's `WORKDIR` (`data` under `/`).
# `itzg/minecraft-server`'s `scripts/start-configuration` line 161 (at commit
# `2ad126f9cd9cabe39ae4c1f8b272b0cc712f9d5b`) explicitly runs `cd /data || exit 1`.
WORKDIR /
