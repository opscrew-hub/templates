# Pterodactyl's official Panel image, pinned by its multi-arch OCI index digest, run without root.
#
# The image's own entrypoint starts as root, changes file owners and drops to `nginx` later. OpsCrew
# starts every container (web, worker, scheduler and release command) with all Linux capabilities
# dropped, so this image prepares those files while it is built and runs as `nginx` from the start.
FROM {{image:app}}

COPY --chown=root:root --chmod=0755 opscrew-panel.sh /usr/local/bin/opscrew-panel
COPY --chown=root:root --chmod=0644 opscrew-admin.php /app/opscrew-admin.php
COPY --chown=root:root --chmod=0644 opscrew-health.php /app/public/opscrew-health.php
COPY --chown=root:root --chmod=0644 supervisord.conf /etc/supervisord.conf

# The image's own nginx sites: the Panel's, on a port that needs no privilege and logging to the
# container's log, and the private one the image's health check asks. Extensions are off below, so
# their folders go back to root: nothing installs code beside the pinned Panel.
#
# The mail line: the Panel's config/mail.php still sets `encryption`, which its Laravel 13 no longer
# reads, so STARTTLS would be used only when the server offers it. The three options make the
# member's TLS choice hold: `starttls` refuses a server without it.
#
# The database client: the first migration loads the Panel's schema with the image's `mysql`, which
# is MariaDB's. It lacks MySQL's login plugin (Alpine's `mariadb-connector-c` has it) and refuses the
# certificate MySQL signs for itself. This client's connection stays encrypted. It and the Panel's
# own connection never leave the app's private network.
RUN set -eux; \
	apk add --no-cache mariadb-connector-c; \
	sed -e 's/listen 80;/listen 8000;/' -e 's!^\( *error_log\) .*;!\1 stderr error;!' \
		.github/docker/default.conf > /etc/nginx/http.d/default.conf; \
	grep -q 'listen 8000;' /etc/nginx/http.d/default.conf; \
	cp .github/docker/health.conf /etc/nginx/http.d/health.conf; \
	sed -i -e '/^user /d' -e 's!^error_log .*;!error_log stderr warn;!' /etc/nginx/nginx.conf; \
	sed -i "s/'transport' => 'smtp',/&\n            'scheme' => env('MAIL_TLS') === 'implicit' ? 'smtps' : 'smtp',\n            'auto_tls' => env('MAIL_TLS') !== 'none',\n            'require_tls' => env('MAIL_TLS') === 'starttls',/" config/mail.php; \
	test "$(grep -c MAIL_TLS config/mail.php)" = 3; \
	php -l config/mail.php; \
	printf '[client]\nssl-verify-server-cert=OFF\n' > /etc/my.cnf.d/opscrew.cnf; \
	mkdir -p storage/app/private storage/app/public /run/nginx /var/lib/nginx/tmp /var/log/nginx; \
	chown -R nginx:nginx storage bootstrap/cache /run/nginx /var/lib/nginx /var/log/nginx; \
	chown -R root:root extensions public/assets/extensions; \
	chmod -R a+rX extensions public/assets/extensions

# What never changes between projects. Settings come from the environment only, so the address, mail
# and proxies stay what OpsCrew deploys. Queue worker and scheduler run in containers of their own.
ENV APP_ENVIRONMENT_ONLY=true \
	PTERODACTYL_EXTENSIONS_ENABLED=false \
	QUEUE_WORKER_ENABLED=false \
	SCHEDULER_ENABLED=false \
	LOG_CHANNEL=stderr \
	LOG_LEVEL=info \
	CACHE_STORE=redis \
	SESSION_DRIVER=redis \
	SESSION_CONNECTION=sessions \
	SESSION_SECURE_COOKIE=true \
	QUEUE_CONNECTION=redis \
	REDIS_HOST=cache \
	REDIS_PORT=6379 \
	TRUSTED_PROXIES=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16

WORKDIR /app
USER nginx
EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/opscrew-panel"]
CMD ["web"]
