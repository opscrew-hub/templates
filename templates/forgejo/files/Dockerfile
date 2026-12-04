# Forgejo's official rootless image, pinned by its index digest.
FROM {{image:app}}
# Install the root-owned env bridge, entrypoint, and first-deploy release bootstrap scripts, then
# drop back to `git` (`1000:1000`).
USER root
COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/
USER 1000:1000
# OpsCrew keeps `/var/lib/gitea` relative to this `WORKDIR`, never `WORKDIR` itself.
WORKDIR /var/lib
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]
CMD []
