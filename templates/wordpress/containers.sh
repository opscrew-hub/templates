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
# The install takes less than a second, so the database itself picks the moment: once it holds that
# many tables and the condition is true, it lets nobody write until the release is killed.
stopped_at() { # a number of tables, the mark's included, and a condition
  my mariadb -h 127.0.0.1 -u root -nN app > "$work/held" << SQL &
delimiter //
begin not atomic
  declare ends datetime default sysdate() + interval 60 second;
  while (select count(*) from information_schema.tables where table_schema = 'app') < $1 and sysdate() < ends do do sleep(0.002); end while;
  while not ($2) and sysdate() < ends do do sleep(0.002); end while;
end//
flush tables with read lock//
select 'held'//
do sleep(5)//
SQL
  local lock=$! p
  release b & p=$!
  for _ in $(seq 700); do grep -q held "$work/held" && break; sleep 0.1; done
  docker kill $id-b > /dev/null 2>&1; wait $p; ended=$?; wait $lock
  # A write that waited can still go through once the database takes writes again.
  for _ in $(seq 30); do [ "$(sq "select count(*) from information_schema.processlist where user = 'app'")" = 0 ] && break; sleep 1; done
}
starts_over() { # what
  local at="$(count '') tables, users $(sq 'select count(*) from wp_users'), posts $(sq 'select count(*) from wp_posts')"
  want "ended with $ended, mark $(count "and table_name = 'wp_opscrew_install'")" "ended with 137, mark 1" "stopped $1, at $at"
  release a; want "exit $?, $(state), $(said 'starting over')" "$good, 1" "the release after it"
}
empty; stopped_at 1 true; starts_over "at the mark"
empty; stopped_at 2 true; starts_over "at the first table"
empty; stopped_at 7 true; starts_over "between the tables"
empty; stopped_at 13 true; starts_over "at the last table"
empty; stopped_at 13 "exists (select 1 from wp_options)"; starts_over "at the settings"
empty; stopped_at 13 "exists (select 1 from wp_users)"; starts_over "at the administrator"
empty; stopped_at 13 "exists (select 1 from wp_posts)"; starts_over "at the first post"
empty; stopped_at 13 "exists (select 1 from wp_users)"
stopped_at 1 "(select count(*) from information_schema.tables where table_schema = 'app') < 8"; starts_over "while it started over"
port=80
signs_in() { status web /wp-login.php -H 'X-Forwarded-Proto: https' --data-urlencode log=owner --data-urlencode "pwd=$1"; }
app web -d > /dev/null; want "$(healthy web /opscrew-health.php 60)" healthy "the app"
want "$(signs_in "$first") $(signs_in wrong)" "302 200" "the administrator signs in, another password doesn't"
docker rm -f -v $id-web > /dev/null
site() { empty; load < "$work/site.sql"; }
site; sq 'create table wp_opscrew_install (id int); update wp_posts set ID = 40 where ID = 1'
unchanged "a site beside the mark" "holds a site beside a stopped install"
site; sq 'drop table wp_options'; unchanged "a site without its settings" "only part of a WordPress site"
site; sq 'drop table wp_users'; unchanged "a site without its users" "only part of a WordPress site"
empty; release a -e WORDPRESS_ADMIN_PASSWORD=short; want "exit $?, tables $(count ''), $(said 'must have at least 8 characters')" "exit 1, tables 0, 1" "a short password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
finish
