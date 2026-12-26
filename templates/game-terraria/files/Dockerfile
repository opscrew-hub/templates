# A native Terraria server: Re-Logic's official PC dedicated server on Debian Trixie, both pinned,
# with OpsCrew's game agent.
FROM {{image:app}} AS release

# Re-Logic's Linux server archive carries an x86-64 binary only ([release]). Elsewhere the image
# would build, and the game would fail at its first start.
RUN if [ "$(dpkg --print-architecture)" != amd64 ]; then \
        echo "Terraria's dedicated server runs on amd64 only, and this machine is $(dpkg --print-architecture). Deploy it to an amd64 server." >&2; \
        exit 1; \
    fi

# Re-Logic's official PC dedicated server archive ([release]), checked against its pinned SHA-256
# before anything is unpacked. Only the Linux server files stay; the archive itself stays out of
# the final image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && curl --fail --silent --show-error --location --proto '=https' --output /tmp/terraria-server.zip \
        https://terraria.org/api/download/pc-dedicated-server/terraria-server-1462.zip \
    && echo "51a1f96c9f2c781cfaa28bd2467d4d11427fad3da90c3e6d21984ba6278deb80  /tmp/terraria-server.zip" \
        | sha256sum --check --strict - \
    && unzip -q /tmp/terraria-server.zip '1462/Linux/*' -d /tmp/terraria-unpacked \
    && mv /tmp/terraria-unpacked/1462/Linux /opt/terraria \
    && rm -rf /tmp/terraria-server.zip /tmp/terraria-unpacked \
        /opt/terraria/Terraria.png /opt/terraria/open-folder \
    && chmod -R u=rwX,go=rX /opt/terraria \
    && chmod 0755 /opt/terraria/TerrariaServer /opt/terraria/TerrariaServer.bin.x86_64

FROM {{image:app}}

# The game agent's folder, readable by every user, and `libatomic1`, which the official Node binary
# links ([node-image]), from the image's own distribution.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/opscrew-game-agent

# Terraria's server, owned by root and outside `/data`, so the game can't change its own files.
COPY --from=release --chown=root:root /opt/terraria /opt/terraria

# The one Node binary the game agent runs on, from the official Node.js image ([node-image]), and
# the agent ([agent]), in their own folder, owned by root and read-only to the game's user.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-game-agent/node
COPY --chown=root:root --chmod=0644 opscrew-game-agent.mjs /opt/opscrew-game-agent/opscrew-game-agent.mjs

COPY --chown=root:root --chmod=0755 opscrew-game-entrypoint.sh /usr/local/bin/

# With no arguments the entrypoint starts the game; a worker's command goes straight to `exec "$@"`.
ENTRYPOINT ["/usr/local/bin/opscrew-game-entrypoint.sh"]
CMD []
# OpsCrew keeps `storage` (`/data`) relative to the last stage's `WORKDIR` (`data` under `/`).
WORKDIR /
