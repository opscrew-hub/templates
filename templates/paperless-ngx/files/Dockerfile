# Official Paperless-ngx multi-arch image, pinned by its OCI image index digest.
FROM {{image:app}}

USER root
# Keep application source code owned by root (read-only to `paperless`), prepare the
# storage tree owned by `paperless` (UID/GID 1000), and install root-owned bridge scripts. The
# broker's folder belongs to the user its container runs as (`valkey`, 999:1000 in its image): a new
# volume takes the owner this image gives the folder.
RUN chown -R root:root /usr/src/paperless/src \
 && install -d -o paperless -g paperless -m 0750 \
      /usr/src/paperless/storage \
      /usr/src/paperless/storage/data \
      /usr/src/paperless/storage/media \
      /usr/src/paperless/storage/consume \
      /usr/src/paperless/storage/scratch \
 && install -d -o 999 -g 1000 -m 0700 /usr/src/paperless/redis
COPY --chown=root:root --chmod=0644 opscrew_visitor.py /usr/src/paperless/src/opscrew_visitor.py
# The image compiles its Python files at each start, but skips it for a container that isn't root's,
# which then takes much longer to answer. Run that same step once, here.
RUN PAPERLESS_SRC_DIR=/usr/src/paperless/src bash /etc/s6-overlay/s6-rc.d/init-compile-bytecode/run
# `opscrew-release.sh` has done these three before a version starts, and `opscrew-init-index.sh` adds
# a check of the database to the search index step. The build fails if a later image has other steps.
RUN for step in init-migrations init-superuser init-system-checks; do \
      test -f "/etc/s6-overlay/s6-rc.d/$step/run" || exit 1; \
      printf '#!/bin/sh\nexit 0\n' > "/etc/s6-overlay/s6-rc.d/$step/run"; \
    done \
 && grep -q 'python3 manage.py document_index reindex --if-needed --no-progress-bar' /etc/s6-overlay/s6-rc.d/init-search-index/run
COPY --chown=root:root --chmod=0755 opscrew-init-index.sh /etc/s6-overlay/s6-rc.d/init-search-index/run
COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/
USER paperless

# Consolidate persistent paths under `/usr/src/paperless/storage`, trust OpsCrew's HTTPS reverse
# proxy headers, send cookies over HTTPS only, keep public signups closed, and turn off update
# checks so the pinned digest stays authoritative. An upload waits in the scratch folder until it is
# read, so that folder is kept as the queue is; in `/tmp` a deploy would lose it.
ENV PAPERLESS_DATA_DIR=/usr/src/paperless/storage/data \
    PAPERLESS_MEDIA_ROOT=/usr/src/paperless/storage/media \
    PAPERLESS_CONSUMPTION_DIR=/usr/src/paperless/storage/consume \
    PAPERLESS_SCRATCH_DIR=/usr/src/paperless/storage/scratch \
    PAPERLESS_DBENGINE=postgresql \
    PAPERLESS_REDIS=redis://broker:6379 \
    PAPERLESS_COOKIE_SECURE=true \
    PAPERLESS_USE_X_FORWARD_HOST=true \
    PAPERLESS_PROXY_SSL_HEADER='["HTTP_X_FORWARDED_PROTO", "https"]' \
    PAPERLESS_ACCOUNT_ALLOW_SIGNUPS=false \
    PAPERLESS_ENABLE_UPDATE_CHECK=false

# OpsCrew keeps the folders below `WORKDIR /usr/src/paperless`, never `WORKDIR` itself. Every s6-overlay init and service script `cd`s to `PAPERLESS_SRC_DIR`.
WORKDIR /usr/src/paperless
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
