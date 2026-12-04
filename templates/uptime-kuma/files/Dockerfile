# Official Uptime Kuma slim image, pinned by its multi-arch OCI index digest.
FROM {{image:app}}

USER root
RUN install -d -o node -g node -m 0750 /app/data
COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh opscrew-bootstrap.cjs /usr/local/bin/
USER node

# OpsCrew keeps `/app/data` relative to `WORKDIR /app`, never `WORKDIR` itself.
WORKDIR /app
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]
CMD ["node", "server/server.js"]
