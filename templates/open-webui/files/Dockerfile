# Official Open WebUI multi-arch slim image, pinned by its OCI image index digest.
FROM {{image:app}}

USER root
RUN groupadd --system --gid 1000 openwebui \
 && useradd --system --uid 1000 --gid 1000 --home-dir /tmp --shell /usr/sbin/nologin openwebui \
 && install -d -o openwebui -g openwebui -m 0750 /app/backend/data
USER openwebui

# Keep authentication on, secure session cookies behind OpsCrew's HTTPS edge, disable version
# update checks, and point HOME to /tmp so nothing writes under /root.
ENV HOME=/tmp \
    DATA_DIR=/app/backend/data \
    WEBUI_AUTH=true \
    WEBUI_SESSION_COOKIE_SECURE=true \
    ENABLE_VERSION_UPDATE_CHECK=false

# OpsCrew keeps `/app/backend/data` relative to `WORKDIR /app/backend`, never `WORKDIR` itself.
WORKDIR /app/backend
CMD ["bash", "start.sh"]
