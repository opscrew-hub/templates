# Official Nextcloud Apache image, pinned by its multi-arch OCI index digest.
FROM {{image:app}}

COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh

# OpsCrew keeps `/var/www/html` relative to this `WORKDIR`, never `WORKDIR` itself.
# `opscrew-entrypoint.sh` switches back into `/var/www/html` before execing `/entrypoint.sh`.
WORKDIR /var/www
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
CMD ["apache2-foreground"]
