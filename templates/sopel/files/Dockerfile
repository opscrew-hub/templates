# Sopel's own image, pinned by its index digest.
FROM {{image:app}}

COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh
# The bot's code belongs to its own user in the image: it gets to change only its data.
RUN chown root:root /home/sopel && chown -R root:root /home/sopel/.local
# The image starts as root only to change its user's ids and to install packages at each start. The
# bot needs neither, so it runs as the image's own user from the start and needs no capability.
USER sopel
# OpsCrew keeps `.sopel` relative to this folder.
WORKDIR /home/sopel
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
