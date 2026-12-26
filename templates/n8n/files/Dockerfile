# Official n8n multi-arch image, pinned by its OCI image index digest.
FROM {{image:app}}

USER root
COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh opscrew-bootstrap.mjs /usr/local/bin/
USER node

# Run behind OpsCrew's HTTPS reverse proxy with secure cookies, strict settings file permissions,
# and in-app version checks and telemetry disabled so the pinned digest stays authoritative.
# Data tables are off: n8n creates a database table for each one while it runs, which the running
# app's PostgreSQL login may not do.
ENV N8N_PROTOCOL=https \
    N8N_PROXY_HOPS=1 \
    N8N_SECURE_COOKIE=true \
    N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true \
    N8N_VERSION_NOTIFICATIONS_ENABLED=false \
    N8N_DIAGNOSTICS_ENABLED=false \
    N8N_DISABLED_MODULES=data-table

# OpsCrew keeps `/home/node/.n8n` relative to `WORKDIR /home/node`, never `WORKDIR` itself.
WORKDIR /home/node
ENTRYPOINT ["tini", "--", "/usr/local/bin/opscrew-entrypoint.sh"]
