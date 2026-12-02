# Stalwart's official image, pinned by its index digest.
FROM {{image:app}}
# Keep config.json in the data folder, so one kept folder holds both: CONFIG_PATH replaces the
# image's `--config /etc/stalwart/config.json` (https://stalw.art/docs/configuration/environment-variables/).
ENV CONFIG_PATH=/var/lib/stalwart/config.json
# One level above the data folder, which OpsCrew keeps as the app's folder `stalwart`.
WORKDIR /var/lib
