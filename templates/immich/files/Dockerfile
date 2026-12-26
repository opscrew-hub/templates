# Immich's `immich-server` image, pinned by its multi-arch OCI index digest: the web app, the API and
# the background jobs. Immich's three other containers run beside it from their own images.
FROM {{image:app}}

# OpsCrew mounts every kept folder in this container too, and the release command runs in it before the
# others start, so a new volume takes the owner this image gives the folder: 1000 for the
# server and machine learning, as in Immich's own docker-compose.rootless.yml, and 999, the
# `postgres` user of Immich's database image, for the database.
USER root
RUN install -d -o 1000 -g 1000 -m 0750 /data /cache /model-cache \
 && install -d -o 999 -g 999 -m 0700 /var/lib/postgresql/data
COPY --chmod=0755 opscrew-start.sh /usr/local/bin/opscrew-start.sh
COPY --chmod=0644 first-admin.mjs /usr/local/lib/opscrew-first-admin.mjs
USER 1000:1000

# The kept folders are relative to the last stage's WORKDIR; `start.sh` finds the server from its
# own place on `PATH`.
WORKDIR /

# The image's own entrypoint (`tini -- /bin/bash -c`) runs this instead of `start.sh`: the
# administrator is registered first, so nobody else can be.
CMD ["opscrew-start.sh"]
