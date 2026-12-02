# WordPress's official image, pinned by its index digest.
FROM {{image:app}}
# The image's "Static image / updates-via-redeploy" layout (https://hub.docker.com/_/wordpress):
# Apache serves the image's own copy of WordPress, so each pin is the WordPress that runs, and
# OpsCrew keeps only wp-content, the folder `wp-content` here.
WORKDIR /usr/src/wordpress
RUN set -eux; \
	find /etc/apache2 -name '*.conf' -type f -exec sed -ri -e "s!/var/www/html!$PWD!g" -e "s!Directory /var/www/!Directory $PWD!g" '{}' +
# Reads OpsCrew's database variables and the keys and salts, and loads the SMTP file. With a
# non-empty wp-config.php in place, the image's entrypoint writes none of its own.
COPY wp-config.php ./
# SMTP from the app's variables, outside the served folder and the kept wp-content.
COPY opscrew-smtp.php /usr/src/opscrew-smtp.php
