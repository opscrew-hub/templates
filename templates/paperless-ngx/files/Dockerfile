# Official Paperless-ngx multi-arch image, pinned by its OCI image index digest.
FROM {{image:app}}

USER root
# Keep application source code owned by root (read-only to `paperless`), prepare the single
# consolidated storage tree owned by `paperless` (UID/GID 1000), and install root-owned bridge
# scripts.
RUN chown -R root:root /usr/src/paperless/src \
 && install -d -o paperless -g paperless -m 0750 \
      /usr/src/paperless/storage \
      /usr/src/paperless/storage/data \
      /usr/src/paperless/storage/media \
      /usr/src/paperless/storage/consume
COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh /usr/local/bin/
USER paperless

# Consolidate persistent paths under `/usr/src/paperless/storage`, trust OpsCrew's HTTPS reverse
# proxy headers, keep public signups closed, and turn off update checks so the pinned digest stays
# authoritative.
ENV PAPERLESS_DATA_DIR=/usr/src/paperless/storage/data \
    PAPERLESS_MEDIA_ROOT=/usr/src/paperless/storage/media \
    PAPERLESS_CONSUMPTION_DIR=/usr/src/paperless/storage/consume \
    PAPERLESS_DBENGINE=postgresql \
    PAPERLESS_USE_X_FORWARD_HOST=true \
    PAPERLESS_PROXY_SSL_HEADER='["HTTP_X_FORWARDED_PROTO", "https"]' \
    PAPERLESS_ACCOUNT_ALLOW_SIGNUPS=false \
    PAPERLESS_ENABLE_UPDATE_CHECK=false

# OpsCrew keeps `/usr/src/paperless/storage` relative to `WORKDIR /usr/src/paperless`, never
# `WORKDIR` itself. Every s6-overlay init and service script `cd`s to `PAPERLESS_SRC_DIR`.
WORKDIR /usr/src/paperless
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
