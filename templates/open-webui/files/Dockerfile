# Official Open WebUI multi-arch slim image, pinned by its OCI image index digest.
FROM {{image:app}}

USER root
RUN groupadd --system --gid 1000 openwebui \
 && useradd --system --uid 1000 --gid 1000 --home-dir /tmp --shell /usr/sbin/nologin openwebui \
 && install -d -o openwebui -g openwebui -m 0750 /app/backend/data
# Lets the release command, not the running app, make the table of document vectors, and keeps the
# site closed while it has no administrator.
COPY --chown=root:root --chmod=0644 opscrew-pgvector.py opscrew-admin.py /usr/local/lib/
RUN python3 /usr/local/lib/opscrew-pgvector.py && python3 /usr/local/lib/opscrew-admin.py
# The image ships its Python code uncompiled and this user can't save the compiled files, so every
# start would compile it again. A file that doesn't compile is no reason to stop: it only starts slower.
RUN set -eu; \
    libraries="$(python3 -c 'import site; print(site.getsitepackages()[0])')"; \
    test -d "$libraries/fastapi"; \
    python3 -m compileall -q -j 0 /app/backend "$libraries" || true
COPY --chown=root:root --chmod=0755 opscrew-release.sh /usr/local/bin/opscrew-release.sh
USER openwebui

# Keep authentication on, secure session cookies behind OpsCrew's HTTPS edge, disable version
# update checks, and point HOME to /tmp so nothing writes under /root. The app's own database login
# can't change the schema, so opscrew-release.sh migrates the database before each new version starts.
# Documents and web pages go to the model whole until the administrator picks a provider for
# embeddings and turns that off: the slim image makes no embeddings itself.
ENV HOME=/tmp \
    DATA_DIR=/app/backend/data \
    WEBUI_AUTH=true \
    ENABLE_SIGNUP=false \
    WEBUI_SESSION_COOKIE_SECURE=true \
    ENABLE_VERSION_UPDATE_CHECK=false \
    ENABLE_DB_MIGRATIONS=false \
    BYPASS_EMBEDDING_AND_RETRIEVAL=true \
    BYPASS_WEB_SEARCH_EMBEDDING_AND_RETRIEVAL=true \
    PGVECTOR_CREATE_EXTENSION=false \
    PGVECTOR_INDEX_METHOD=hnsw

# OpsCrew keeps `/app/backend/data` relative to `WORKDIR /app/backend`, never `WORKDIR` itself.
WORKDIR /app/backend
# Pages on other websites can't read the site's answers.
CMD ["sh", "-c", "export CORS_ALLOW_ORIGIN=\"${CORS_ALLOW_ORIGIN:-$(printf %s \"$WEBUI_URL\" | cut -d/ -f1-3)}\"; exec bash start.sh"]
