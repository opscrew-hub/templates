# A native tModLoader server: tModLoader's official release on Microsoft's .NET runtime, both pinned,
# with OpsCrew's game agent.
FROM {{image:app}} AS release

# tModLoader's dedicated server runs on amd64 only ([readme]). Elsewhere the image would build, and
# the game would fail at its first start.
RUN if [ "$(dpkg --print-architecture)" != amd64 ]; then \
        echo "tModLoader's server runs on amd64 only, and this machine is $(dpkg --print-architecture). Deploy it to an amd64 server." >&2; \
        exit 1; \
    fi

# tModLoader's official release archive ([release]), checked against the SHA-256 GitHub publishes for
# it before anything is unpacked. The client's sound, video and arm64 libraries go, since a server
# never loads them; so do the scripts that download .NET, which the base image already has.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && curl --fail --silent --show-error --location --proto '=https' --output /tmp/tModLoader.zip \
        https://github.com/tModLoader/tModLoader/releases/download/v2026.10.3.1/tModLoader.zip \
    && echo "dea9c28d015997e2f6f4222f29112cf62d456d3be183b088421ef00bf30fd7d4  /tmp/tModLoader.zip" \
        | sha256sum --check --strict - \
    && unzip -q /tmp/tModLoader.zip -d /opt/tmodloader \
    && rm -rf /opt/tmodloader/Libraries/Native/Linux-arm64 /opt/tmodloader/LaunchUtils \
        /opt/tmodloader/DedicatedServerUtils \
    && chmod -R u=rwX,go=rX /opt/tmodloader

FROM {{image:app}}

# The game agent's folder, readable by every user, and `libatomic1`, which the official Node binary
# links ([node-image]), from the image's own distribution.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/opscrew-game-agent

# tModLoader, owned by root and outside `/data`, so neither the game nor a mod can change it.
# It writes its logs beside itself, so that folder is a link into `/data`.
COPY --from=release --chown=root:root /opt/tmodloader /opt/tmodloader
RUN ln -s /data/tModLoader-Logs /opt/tmodloader/tModLoader-Logs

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
