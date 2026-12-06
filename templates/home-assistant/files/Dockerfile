# Official Home Assistant Core multi-arch image, pinned by its OCI image index digest.
FROM {{image:app}}

# Run rootless so `/usr/src/homeassistant` and system Python stay owned by root and read-only,
# leaving only `/config` writable.
USER root
RUN addgroup -S homeassistant \
 && adduser -S -G homeassistant -h /tmp -s /sbin/nologin homeassistant \
 && install -d -o homeassistant -g homeassistant -m 0750 /config
COPY --chown=root:root --chmod=0755 opscrew-init-config.py opscrew-bootstrap.py opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/
USER homeassistant

# Match upstream's mimalloc allocator (`rootfs/etc/services.d/home-assistant/run`) and keep HOME in
# /tmp so nothing writes outside `/config`.
ENV HOME=/tmp \
    PYTHONMALLOC=mimalloc

# OpsCrew keeps `/config` relative to `WORKDIR /`, never `WORKDIR` itself.
WORKDIR /
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
CMD ["python3", "-P", "-m", "homeassistant", "--config", "/config"]
