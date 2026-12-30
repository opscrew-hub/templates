# AzuraCast's official all-in-one image, pinned by its index digest (template.yaml's [registry]),
# with OpsCrew's radio agent and the Node binary it runs on. The agent runs from this image as the
# worker `agent` (template.yaml's [agent]). Under the core's hardening of the app's container
# AzuraCast starts only with the capabilities in template.yaml's `app.capAdd`.
FROM {{image:app}}

# `libatomic1`, which the official Node binary links (template.yaml's [node-image]), from the
# image's own distribution, Debian trixie ([dockerfile]). The agent's folder is created here,
# readable by every user.
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o root -g root -m 0755 /opt/opscrew-radio-agent

# The one Node binary the agent runs on, from the official Node.js image ([node-image]), and the
# agent ([agent]), in their own folder, off `PATH`, owned by root and read-only to other users.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-radio-agent/node
COPY --chown=root:root --chmod=0644 opscrew-radio-agent.mjs /opt/opscrew-radio-agent/opscrew-radio-agent.mjs

# The agent reads AzuraCast's public now playing, not Icecast-KH's status ([agent]).
ENV OPSCREW_RADIO_STACK=azuracast

# Above both kept roots, `/var/azuracast` and `/var/lib/mysql`.
WORKDIR /var

# The image's own start, `tini -- /usr/local/bin/my_init --no-main-command` ([dockerfile]), moved
# into the CMD under no ENTRYPOINT, so the worker `agent`'s command
# (`/opt/opscrew-radio-agent/node /opt/opscrew-radio-agent/opscrew-radio-agent.mjs`) replaces it
# ([core-workers]) and never runs `my_init`. The vault fills the agent's token in the app's
# environment too, and `my_init` writes every variable into `/container.env`, readable by every
# user ([init]): `env -u` drops the token before `tini` starts it, so only the agent holds it.
ENTRYPOINT []
CMD ["/usr/bin/env", "-u", "OPSCREW_RADIO_AGENT_TOKEN", "tini", "--", "/usr/local/bin/my_init", "--no-main-command"]
