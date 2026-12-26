#!/bin/sh
# Finishes an upgrade that was stopped halfway. The image starts one only while the files are still
# the old version's, so without this the site would stay in maintenance mode, or let anyone who opens
# it start the upgrade. `opscrew-entrypoint.sh` leaves the mark before each upgrade.
set -eu
mark=/var/www/html/config/opscrew-upgrading
[ -e "$mark" ] || exit 0
# `occ upgrade` does nothing in maintenance mode, and turns that on and off by itself.
php /var/www/html/occ maintenance:mode --off
php /var/www/html/occ upgrade --no-interaction
rm "$mark"
