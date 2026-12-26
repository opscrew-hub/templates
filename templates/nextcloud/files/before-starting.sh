#!/bin/sh
# The image runs this after its install or upgrade, just before Nextcloud answers.
set -eu

# Finishes an upgrade that was stopped halfway. The image starts one only while the files are still
# the old version's, so without this the site would stay in maintenance mode, or let anyone who opens
# it start the upgrade. `opscrew-entrypoint.sh` leaves the mark before each upgrade.
mark=/var/www/html/config/opscrew-upgrading
if [ -e "$mark" ]; then
  # `occ upgrade` does nothing in maintenance mode, and turns that on and off by itself.
  php /var/www/html/occ maintenance:mode --off
  php /var/www/html/occ upgrade --no-interaction
  rm "$mark"
fi

# Finishes the first install, also one that was stopped after Nextcloud's own part: the site's
# address, then the administrator's real password instead of the throwaway one. An account with
# another password isn't touched.
status=0
/usr/local/bin/opscrew-database installing || status=$?
case "$status" in
  0) ;;
  10)
    php /var/www/html/occ config:system:set trusted_domains 1 --value="$NEXTCLOUD_TRUSTED_DOMAINS"
    real="${OPSCREW_ADMIN_PASSWORD:-$NEXTCLOUD_ADMIN_PASSWORD}"
    NC_PASS="$real" \
      php /var/www/html/occ user:resetpassword --password-from-env "$NEXTCLOUD_ADMIN_USER"
    ;;
  *) exit "$status" ;;
esac
/usr/local/bin/opscrew-database installed
