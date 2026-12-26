# Stalwart's official image, pinned by its index digest, with OpsCrew's mail agent and the Node
# binary it runs on. The agent runs from this image as the worker `agent` (template.yaml's [agent]).
FROM {{image:app}}
# Keep config.json in the data folder, so one kept folder holds both: CONFIG_PATH replaces the
# image's `--config /etc/stalwart/config.json` (https://stalw.art/docs/configuration/environment-variables/).
ENV CONFIG_PATH=/var/lib/stalwart/config.json

# template.yaml's [node-image]: the official Node binary links libatomic, which Stalwart's Debian
# trixie image lacks [registry]: install it from the image's own distribution. The agent's
# folder is created here, readable by every user.
#
# The image gives its Stalwart binary the file capability cap_net_bind_service
# (https://github.com/stalwartlabs/stalwart/blob/v1.2.4/Dockerfile). OpsCrew starts every container
# without any capability, and the kernel refuses to run such a file there, so it goes. The mail ports
# below 1024 don't need it: Docker lets every user open them inside a container
# (`net.ipv4.ip_unprivileged_port_start=0`).
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/opscrew-mail-agent \
    && setcap -r /usr/local/bin/stalwart \
    && test -z "$(getcap /usr/local/bin/stalwart)"

# The one Node binary the agent runs on, from the official Node.js image ([node-image]), and the
# agent ([agent]), in their own folder, off `PATH`. Owned by root and read-only to the `stalwart`
# user that Stalwart and the agent run as.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-mail-agent/node
COPY --chown=root:root --chmod=0644 opscrew-mail-agent.mjs /opt/opscrew-mail-agent/opscrew-mail-agent.mjs
# The release command, which does Stalwart's first setup (template.yaml's [setup]).
COPY --chown=root:root --chmod=0644 opscrew-setup.mjs /opt/opscrew-mail-agent/opscrew-setup.mjs

# [registry]: back to the image's own user.
USER stalwart

# [registry]: the image's ENTRYPOINT is Stalwart itself, with `--config /etc/stalwart/config.json`
# as its CMD. Both move to the CMD, so the app runs Stalwart with the same arguments as before, and
# the worker `agent`'s command (`/opt/opscrew-mail-agent/node
# /opt/opscrew-mail-agent/opscrew-mail-agent.mjs`) replaces it ([core-workers]). Under Stalwart's
# ENTRYPOINT, that command would reach Stalwart as its arguments. The vault fills the agent's token,
# the optional read key (template.yaml's [read-key]) and the first administrator's password in the
# app's environment too: the command unsets them before Stalwart starts (as the game templates'
# entrypoint unsets theirs). The exporter's password stays: Stalwart reads it from its environment
# (template.yaml's [metrics]).
#
# Stalwart's log: nothing here sets where it goes. The tracer is an object in Stalwart's data
# store, and the release command makes it the Console tracer. See template.yaml's [log].
ENTRYPOINT []
CMD ["/bin/sh", "-c", "unset STALWART_ADMIN_PASSWORD OPSCREW_MAIL_AGENT_TOKEN OPSCREW_MAIL_STALWART_KEY; exec /usr/local/bin/stalwart --config /etc/stalwart/config.json"]

# One level above the data folder, which OpsCrew keeps as the app's folder `stalwart`.
WORKDIR /var/lib
