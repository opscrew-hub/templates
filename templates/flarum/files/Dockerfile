# Flarum 2.0.2 for OpsCrew's Flarum template. Flarum publishes no Docker image; it publishes
# installation archives, each with its composer.lock and the vendor folder it installs, built on
# every release (https://github.com/flarum/installation-packages, linked from
# https://docs.flarum.org/install#installing-by-unpacking-an-archive). This file builds the one for
# PHP 8.4 on PHP's official image, both pinned: the archive by its commit and SHA-256, the images by
# their index digests.

# Stage 1: Flarum's archive, checked against its SHA-256 before anything reads it.
FROM {{image:app}} AS flarum
# Composer, from its official image (https://hub.docker.com/_/composer, "As part of your PHP
# project's Dockerfile"), only in this stage.
COPY --from={{image:composer}} /usr/bin/composer /usr/local/bin/composer
WORKDIR /flarum
# - The archive bundles Flarum's extension manager (its README), which lets an admin install
#   Composer packages and update Flarum from the dashboard (https://docs.flarum.org/install, "The
#   extension manager allows an admin user to install any composer package"): code changing inside
#   the container, away from the pin. `composer remove` takes it and the packages only it needs
#   out; --minimal-changes keeps every other package at the archive's locked version, and neither
#   scripts nor plugins run. With Packagist turned off for this project
#   (https://getcomposer.org/doc/05-repositories.md#disabling-packagist-org), the removal works
#   from the archive's own composer.lock alone and asks no server.
# - Every entry in the archive belongs to uid and gid 33, the image's www-data, which root's `tar`
#   would keep; --no-same-owner makes Flarum's code root's, so only `data` is www-data's.
# - Flarum writes to two folders, `storage` and `public/assets`
#   (https://docs.flarum.org/install#folder-ownership). Both move into `data`, the one folder
#   OpsCrew keeps, and links put them back where Flarum looks: `site.php` names `storage`, and the
#   `flarum-assets` disk is `public/assets`
#   (https://github.com/flarum/framework/blob/v2.0.2/framework/core/src/Filesystem/FilesystemServiceProvider.php).
RUN set -eux; \
	curl -fsSL --proto '=https' -o /tmp/flarum.tar.gz https://raw.githubusercontent.com/flarum/installation-packages/8c23093dea910c2c13b20fae408f458ee50efe5c/packages/v2.x/v2.0.2/flarum-v2.0.2-php8.4.tar.gz; \
	echo '5de9af0920f09706eff008cce41a96568c78a9bb4b12c7f75b66d86debdb5fef  /tmp/flarum.tar.gz' | sha256sum -c -; \
	tar --no-same-owner -xzf /tmp/flarum.tar.gz; \
	rm /tmp/flarum.tar.gz; \
	COMPOSER_ALLOW_SUPERUSER=1 composer config repositories.packagist.org false; \
	COMPOSER_ALLOW_SUPERUSER=1 composer remove flarum/extension-manager --minimal-changes --update-no-dev --no-interaction --no-scripts --no-plugins --no-audit --no-progress; \
	test ! -e vendor/flarum/extension-manager; \
	mkdir data; \
	mv storage data/storage; \
	mv public/assets data/assets; \
	ln -s data/storage storage; \
	ln -s ../data/assets public/assets

# Stage 2: the app, on the same PHP image.
FROM {{image:app}}
# The PHP extensions Flarum asks for (https://docs.flarum.org/install#server-requirements) that the
# php image lacks: gd (with JPEG and WebP: Flarum 2 stores avatars as WebP), pdo_mysql and zip. The
# build packages go again afterwards, keeping the libraries the extensions load, as WordPress's
# official image does it
# (https://github.com/docker-library/wordpress/blob/d38e80ec84af46800d5032344db39351c0bdd5fe/latest/php8.3/apache/Dockerfile).
RUN set -eux; \
	savedAptMark="$(apt-mark showmanual)"; \
	apt-get update; \
	apt-get install -y --no-install-recommends \
		libfreetype6-dev \
		libjpeg-dev \
		libpng-dev \
		libwebp-dev \
		libzip-dev \
	; \
	docker-php-ext-configure gd --with-freetype --with-jpeg --with-webp; \
	docker-php-ext-install -j "$(nproc)" \
		gd \
		pdo_mysql \
		zip \
	; \
	extDir="$(php -r 'echo ini_get("extension_dir");')"; \
	[ -d "$extDir" ]; \
	apt-mark auto '.*' > /dev/null; \
	apt-mark manual $savedAptMark; \
	ldd "$extDir"/*.so \
		| awk '/=>/ { so = $(NF-1); if (index(so, "/usr/local/") == 1) { next }; gsub("^/(usr/)?", "", so); printf "*%s\n", so }' \
		| sort -u \
		| xargs -r dpkg-query --search \
		| cut -d: -f1 \
		| sort -u \
		| xargs -rt apt-mark manual; \
	apt-get purge -y --auto-remove -o APT::AutoRemove::RecommendsImportant=false; \
	rm -rf /var/lib/apt/lists/*; \
	! { ldd "$extDir"/*.so | grep 'not found'; }; \
	err="$(php --version 3>&1 1>&2 2>&3)"; \
	[ -z "$err" ]
# - PHP's production settings, as the php image's documentation asks for production
#   (https://github.com/docker-library/docs/blob/master/php/content.md#configuration): among them
#   uploads of up to 2 MB and requests of up to 8 MB, above Flarum's largest upload, a 2048 KB image
#   (https://github.com/flarum/framework/blob/v2.0.2/framework/core/src/Foundation/AbstractImageValidator.php).
# - Up to 512 MB of memory for one request or command: building the styles, as "Clear cache" and an
#   update do, takes more than PHP's default of 128 MB.
# - mod_rewrite, which Flarum's public/.htaccess needs (https://docs.flarum.org/install#apache); the
#   php image's Apache allows .htaccess files under /var/www/ (`AllowOverride All`).
# - Apache serves Flarum's `public` folder, the only one meant for the web.
RUN set -eux; \
	mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"; \
	echo 'memory_limit = 512M' > "$PHP_INI_DIR/conf.d/opscrew-memory.ini"; \
	a2enmod rewrite; \
	sed -ri -e 's!/var/www/html!/var/www/flarum/public!g' /etc/apache2/sites-available/*.conf
COPY --from=flarum /flarum /var/www/flarum
WORKDIR /var/www/flarum
# Flarum's configuration from the app's variables. With a config.php in place Flarum counts itself
# installed and never serves its web installer
# (https://github.com/flarum/framework/blob/v2.0.2/framework/core/src/Foundation/Site.php).
COPY config.php ./
# The release command, which installs Flarum, outside the served folder.
COPY opscrew-install.php ./
# The health route, in the served folder.
COPY opscrew-health.php public/
# Apache's workers capped for the app's memory.
COPY apache-workers.conf /etc/apache2/conf-available/opscrew-workers.conf
# Only the kept folder is the web server's to write: Flarum's code, owned by root, can't change.
RUN set -eux; \
	a2enconf opscrew-workers; \
	chown -R www-data:www-data data
# OpsCrew starts containers without Linux capabilities: a root Apache could neither become www-data nor
# write www-data's folder. As www-data from the start, it can.
USER www-data
