# maubot's own image, pinned by its index digest.
FROM {{image:app}}

COPY --chown=root:root --chmod=0755 opscrew-entrypoint.py /usr/local/bin/opscrew-entrypoint.py
# The image starts as root to hand its data to this user at each start. The folder belongs to
# it here, so maubot runs as that user from the start and needs no capability.
RUN mkdir -p /data && chown 1337:1337 /data
USER 1337:1337
# Keeps the working folder `/` so OpsCrew persists `/data` relative to it.
WORKDIR /
ENTRYPOINT ["python3", "/usr/local/bin/opscrew-entrypoint.py"]
CMD []
