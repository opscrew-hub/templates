# Official Nextcloud Apache image, pinned by its multi-arch OCI index digest.
FROM {{image:app}}

COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh
COPY --chown=root:root --chmod=0755 opscrew-release.php /usr/local/bin/opscrew-release.php
COPY --chown=root:root --chmod=0755 finish-upgrade.sh /docker-entrypoint-hooks.d/before-starting/

# OpsCrew starts containers without Linux capabilities, so the image's root can't give files to
# `www-data` as its start script does. As `www-data` from the start, it copies them as its own; the
# image already gives that user `/var/www/html`.
USER www-data

# OpsCrew keeps `/var/www/html` relative to this `WORKDIR`, never `WORKDIR` itself.
# `opscrew-entrypoint.sh` switches back into `/var/www/html` before execing `/entrypoint.sh`.
WORKDIR /var/www
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
CMD ["apache2-foreground"]
