# The DNS node's image: dnsdist 2.0 with its configuration, which answers on port 53, and the pull
# agent with the Node binary it runs on. The agent runs from this image as the worker `agent`;
# PowerDNS runs as the companion `pdns`, from its own image.
#
# Sources, read on 2026-12-08:
# [dnsdist]  https://github.com/PowerDNS/pdns/blob/dnsdist-2.0.12/Dockerfile-dnsdist
#            Debian trixie-slim; built with `--sysconfdir=/etc/dnsdist`, so dnsdist reads
#            /etc/dnsdist/dnsdist.conf; runs as `USER pdns`; ENTRYPOINT ["/usr/bin/tini", "--",
#            "/usr/local/bin/dnsdist-startup"], with no CMD.
# [startup]  https://github.com/PowerDNS/pdns/blob/dnsdist-2.0.12/dockerdata/startup.py
#            The start script runs `dnsdist --supervised --disable-syslog`, followed by the
#            arguments it is given.
# [node]     https://github.com/nodejs/docker-node/blob/124c15078a1583bc7507428f416af056abb0ee2b/26/trixie-slim/Dockerfile
#            The official Node.js 26.14.0 image, on Debian trixie-slim too: the release's own
#            binary, checked against its signed SHA-256 list, in /usr/local/bin/node. It installs
#            `libatomic1` and keeps each package whose library the binary links (`ldd`).
# [compose]  https://docs.docker.com/reference/compose-file/container-spec/#command
#            "`command` overrides the default command declared by the container image, for
#            example by Dockerfile's `CMD`."
FROM {{image:app}}

# [node]: the Node binary links libatomic, which dnsdist's image lacks: install it from the same
# Debian release [dnsdist]. The agent's folder is created here, readable by every user.
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/dnssrv

# [node]: the one Node binary the agent needs, built for the same Debian release as dnsdist's
# image [dnsdist], so the libraries it links are there.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /usr/local/bin/node

# [dnsdist]: dnsdist's configuration, in place of the image's example, and the agent. Owned by
# root and read-only to the `pdns` user dnsdist and the agent run as.
COPY --chown=root:root --chmod=0644 dnsdist.conf /etc/dnsdist/dnsdist.conf
COPY --chown=root:root --chmod=0644 dnssrv-node-agent.mjs /opt/dnssrv/dnssrv-node-agent.mjs

# [dnsdist]: back to the image's own user.
USER pdns

# [startup], [compose]: the image's start script moves from ENTRYPOINT to CMD, so the app runs
# dnsdist as before, and the worker's command (`node /opt/dnssrv/dnssrv-node-agent.mjs`, which
# OpsCrew gives as the command) replaces it: tini then runs the agent, not a second dnsdist.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/dnsdist-startup"]

# OpsCrew keeps PowerDNS's folder, /var/lib/powerdns, relative to this WORKDIR, and mounts it here
# too; this image has nothing in it.
WORKDIR /var/lib
