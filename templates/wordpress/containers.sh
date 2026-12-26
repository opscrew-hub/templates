#!/bin/bash
# WordPress's release command: stopped at several moments, beside other data and with failures.
kept=/usr/src/wordpress/wp-content
command="/usr/local/bin/php /usr/src/wordpress/opscrew-install.php"
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made)
settings=(-e DATABASE_URL="mysql://app:$db@db:3306/app" -e WORDPRESS_SITE_URL=https://blog.example.com
  -e WORDPRESS_ADMIN_USERNAME=owner -e WORDPRESS_ADMIN_EMAIL=owner@example.com -e WORDPRESS_ADMIN_PASSWORD="$first")
mariadb
state() { echo "mark $(count "and table_name = 'wp_opscrew_install'"), users $(sq 'select count(*) from wp_users')"; }
good="exit 0, mark 0, users 1"

release a; want "exit $?, $(state)" "$good" "a new database"
release a; want "exit $?, $(state), $(said 'already installed')" "$good, 1" "a second release"
dump > "$work/site.sql"
for s in 0.2 0.4 0.6 0.8 1 1.3 1.6 2; do
  empty; stopped $s; was="ended with $ended, tables $(count ''), $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
site() { empty; load < "$work/site.sql"; }
site; sq 'create table wp_opscrew_install (id int); update wp_posts set ID = 40 where ID = 1'
unchanged "a site beside the mark" "holds a site beside a stopped install"
site; sq 'drop table wp_options'; unchanged "a site without its settings" "only part of a WordPress site"
site; sq 'drop table wp_users'; unchanged "a site without its users" "only part of a WordPress site"
empty; release a -e WORDPRESS_ADMIN_PASSWORD=short; want "exit $?, tables $(count '')" "exit 1, tables 0" "a short password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
finish
