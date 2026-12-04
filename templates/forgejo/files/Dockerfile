# Forgejo's official rootless image, pinned by its index digest.
FROM {{image:app}}
# Install the root-owned entrypoint wrapper that bridges OpsCrew's PostgreSQL and SMTP variables
# into Forgejo's `FORGEJO__*` environment-to-ini variables, then drop back to `git` (`1000:1000`).
USER root
COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh
USER 1000:1000
# OpsCrew keeps `/var/lib/gitea` relative to this `WORKDIR`, never `WORKDIR` itself.
WORKDIR /var/lib
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]
CMD []
