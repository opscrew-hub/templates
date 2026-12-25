# Vaultwarden's official image, pinned by its index digest.
FROM {{image:app}}
COPY --chown=root:root --chmod=0755 opscrew-release.sh /usr/local/bin/opscrew-release.sh
# Keeps the image's working folder `/` so OpsCrew persists `/data` relative to it.
WORKDIR /
