# Official Jellyfin multi-arch image, pinned by its OCI manifest list digest.
FROM {{image:app}}

USER root
RUN groupadd --system --gid 1000 jellyfin \
 && useradd --system --uid 1000 --gid 1000 --home-dir /srv/jellyfin --shell /usr/sbin/nologin jellyfin \
 && install -d -o jellyfin -g jellyfin -m 0750 /srv/jellyfin /srv/jellyfin/data
COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/
USER jellyfin

# Redirect all writable Jellyfin paths under the single kept folder `/srv/jellyfin/data`.
ENV JELLYFIN_DATA_DIR=/srv/jellyfin/data/config \
    JELLYFIN_CONFIG_DIR=/srv/jellyfin/data/config/config \
    JELLYFIN_LOG_DIR=/srv/jellyfin/data/config/log \
    JELLYFIN_CACHE_DIR=/srv/jellyfin/data/cache \
    XDG_CACHE_HOME=/srv/jellyfin/data/cache

# OpsCrew keeps `/srv/jellyfin/data` relative to `WORKDIR /srv/jellyfin`, never `WORKDIR` itself.
WORKDIR /srv/jellyfin
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
CMD ["/jellyfin/jellyfin"]
