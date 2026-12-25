# Official authentik image (`USER 1000`), pinned by its multi-arch OCI index digest.
FROM {{image:app}}

USER root
RUN install -d -o 1000 -g 1000 -m 0750 /data
COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/
COPY --chown=root:root --chmod=0644 opscrew-grants.py /usr/local/lib/opscrew-grants.py
USER 1000

# OpsCrew keeps `/data` relative to `WORKDIR /`, never `WORKDIR` itself.
WORKDIR /
ENTRYPOINT ["dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]
CMD ["server"]
