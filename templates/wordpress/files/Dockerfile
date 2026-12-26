# WordPress's official image, pinned by its index digest.
FROM {{image:app}}
# The image's "Static image / updates-via-redeploy" layout (https://hub.docker.com/_/wordpress):
# Apache serves the image's own copy of WordPress, and OpsCrew keeps only wp-content, the folder
# `wp-content` here. With WordPress's core updates off (wp-config.php), each pin is the WordPress
# that runs. The image's wp-config-docker.php goes: it would be served and boot on its defaults.
# The release command installs WordPress, so its install page isn't needed. The code is root's, so
# only wp-content is the web server's to write, and WordPress can't replace itself.
WORKDIR /usr/src/wordpress
RUN set -eux; \
	find /etc/apache2 -name '*.conf' -type f -exec sed -ri -e "s!/var/www/html!$PWD!g" -e "s!Directory /var/www/!Directory $PWD!g" '{}' +; \
	rm -f wp-config-docker.php wp-admin/install.php; \
	chown -R root:root .; \
	chown -R www-data:www-data wp-content
# Reads OpsCrew's database variables and the keys and salts, and loads the SMTP file. With a
# non-empty wp-config.php in place, the image's entrypoint writes none of its own. The health route
# and the release command, which runs only from the command line, beside it.
COPY wp-config.php opscrew-health.php opscrew-install.php ./
# SMTP from the app's variables, outside the served folder and the kept wp-content.
COPY opscrew-smtp.php /usr/src/opscrew-smtp.php
# 64 MB uploads, in the php image's $PHP_INI_DIR (/usr/local/etc/php).
COPY uploads.ini /usr/local/etc/php/conf.d/opscrew-uploads.ini
# Apache's workers capped for the app's memory.
COPY apache-workers.conf /etc/apache2/conf-available/opscrew-workers.conf
RUN a2enconf opscrew-workers
# OpsCrew starts containers without Linux capabilities: a root Apache could neither become www-data
# nor write www-data's wp-content. As www-data from the start, it can.
USER www-data
