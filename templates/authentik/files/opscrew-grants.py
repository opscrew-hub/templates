"""Lets the app's own database login refresh authentik's materialized view, after a migration.

Changing a group's parents refreshes it from a trigger, as the login that made the change. PostgreSQL
allows that to the view's owner or, from version 17, to a login with `MAINTAIN`.
"""

from os import environ

import psycopg

GRANT = """
DO $$
DECLARE view regclass;
BEGIN
  IF current_setting('server_version_num')::int >= 170000
     AND EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
    FOR view IN SELECT oid FROM pg_class
      WHERE relkind = 'm' AND relnamespace = 'public'::regnamespace LOOP
      EXECUTE format('GRANT MAINTAIN ON %s TO app_runtime', view);
    END LOOP;
  END IF;
END $$
"""

with psycopg.connect(
    host=environ["AUTHENTIK_POSTGRESQL__HOST"],
    port=environ["AUTHENTIK_POSTGRESQL__PORT"],
    dbname=environ["AUTHENTIK_POSTGRESQL__NAME"],
    user=environ["AUTHENTIK_POSTGRESQL__USER"],
    password=environ["AUTHENTIK_POSTGRESQL__PASSWORD"],
) as connection:
    connection.execute(GRANT)
