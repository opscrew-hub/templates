( d="$(mktemp -d)" && trap 'rm -rf "$d"' EXIT && pg_restore -l /tmp/d.dump > "$d/toc" && { ! grep -qE '^[0-9]+; [0-9]+ [0-9]+ (EVENT TRIGGER) ' "$d/toc" || { echo 'PostgreSQL db has event triggers, and separate logins cannot run safely with them: OpsCrew changes the database as the superuser, which would run their code. Remove them with DROP EVENT TRIGGER, then try again.' >&2; false; }; } && printf '%s\n' 'BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL log_statement = '\''none'\'';
SET LOCAL log_min_error_statement = '\''panic'\'';
DO $$
DECLARE taken text;
BEGIN
  SELECT r.rolname INTO taken FROM pg_roles r WHERE r.rolname IN ('\''app_owner'\'', '\''app_runtime'\'')
    AND (NOT r.rolcanlogin OR r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid))
    ORDER BY r.rolname LIMIT 1;
  IF taken IS NOT NULL THEN
    RAISE EXCEPTION '\''The role % already exists in db with other rights than OpsCrew gives it. Drop or rename it, then deploy again.'\'', taken;
  END IF;
END $$;
SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '\''app_owner'\'') AS create_owner,
  NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '\''app_runtime'\'') AS create_runtime \gset
\if :create_owner
\getenv owner_password OPSCREW_OWNER_PASSWORD
CREATE ROLE app_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'\''owner_password'\'';
\endif
\if :create_runtime
\getenv runtime_password OPSCREW_RUNTIME_PASSWORD
CREATE ROLE app_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'\''runtime_password'\'';
\endif
COMMIT;' | psql -X -q -v ON_ERROR_STOP=1 -h db -U app -d postgres && psql -X -q -v ON_ERROR_STOP=1 -h db -U app -d postgres -c "DROP DATABASE IF EXISTS app WITH (FORCE)" -c "CREATE DATABASE app" && { grep -E '^[0-9]+; [0-9]+ [0-9]+ (SCHEMA|EXTENSION|COMMENT - EXTENSION|COMMENT - SCHEMA) ' "$d/toc" || true; } > "$d/first" && pg_restore -h db -U app -d app --no-owner --single-transaction -L "$d/first" /tmp/d.dump && printf '%s\n' 'BEGIN;
SET LOCAL search_path = pg_catalog;
ALTER DATABASE app OWNER TO app_owner;
SELECT format('\''ALTER SCHEMA %I OWNER TO app_owner'\'', n.nspname) FROM pg_namespace n
  WHERE n.nspowner IN ('\''app'\''::regrole, '\''pg_database_owner'\''::regrole) AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\''
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_namespace'\''::regclass AND d.objid = n.oid AND d.deptype = '\''e'\'')
  AND (n.nspname = '\''public'\'' OR NOT EXISTS (SELECT FROM pg_extension e JOIN pg_available_extension_versions v ON v.name = e.extname AND v.version = e.extversion WHERE e.extnamespace = n.oid AND v.schema = n.nspname))
UNION ALL
SELECT format('\''ALTER %s %s OWNER TO app_owner'\'', CASE c.relkind WHEN '\''v'\'' THEN '\''VIEW'\'' WHEN '\''m'\'' THEN '\''MATERIALIZED VIEW'\'' WHEN '\''S'\'' THEN '\''SEQUENCE'\'' WHEN '\''f'\'' THEN '\''FOREIGN TABLE'\'' ELSE '\''TABLE'\'' END, c.oid::regclass)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND c.relkind IN ('\''r'\'', '\''p'\'', '\''v'\'', '\''m'\'', '\''f'\'', '\''S'\'')
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_class'\''::regclass AND d.objid = c.oid AND (d.deptype = '\''e'\'' OR c.relkind = '\''S'\'' AND d.deptype IN ('\''a'\'', '\''i'\'')))
UNION ALL
SELECT format('\''ALTER ROUTINE %s OWNER TO app_owner'\'', o.oid::regprocedure)
  FROM pg_proc o JOIN pg_namespace n ON n.oid = o.pronamespace
  WHERE o.proowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_proc'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER TYPE %s OWNER TO app_owner'\'', o.oid::regtype)
  FROM pg_type o JOIN pg_namespace n ON n.oid = o.typnamespace
  WHERE o.typowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_type'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'') AND o.typtype IN ('\''c'\'', '\''d'\'', '\''e'\'', '\''m'\'', '\''r'\'') AND (o.typtype <> '\''c'\'' OR (SELECT c.relkind FROM pg_class c WHERE c.oid = o.typrelid) = '\''c'\'') AND (o.typtype <> '\''m'\'' OR current_setting('\''server_version_num'\'')::int < 170000)
UNION ALL
SELECT format('\''ALTER COLLATION %s OWNER TO app_owner'\'', o.oid::regcollation)
  FROM pg_collation o JOIN pg_namespace n ON n.oid = o.collnamespace
  WHERE o.collowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_collation'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER STATISTICS %s OWNER TO app_owner'\'', format('\''%I.%I'\'', n.nspname, o.stxname))
  FROM pg_statistic_ext o JOIN pg_namespace n ON n.oid = o.stxnamespace
  WHERE o.stxowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_statistic_ext'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER TEXT SEARCH CONFIGURATION %s OWNER TO app_owner'\'', o.oid::regconfig)
  FROM pg_ts_config o JOIN pg_namespace n ON n.oid = o.cfgnamespace
  WHERE o.cfgowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_ts_config'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER TEXT SEARCH DICTIONARY %s OWNER TO app_owner'\'', o.oid::regdictionary)
  FROM pg_ts_dict o JOIN pg_namespace n ON n.oid = o.dictnamespace
  WHERE o.dictowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_ts_dict'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER OPERATOR %s OWNER TO app_owner'\'', o.oid::regoperator)
  FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace
  WHERE o.oprowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_operator'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER OPERATOR CLASS %s OWNER TO app_owner'\'', format('\''%I.%I USING %I'\'', n.nspname, o.opcname, (SELECT a.amname FROM pg_am a WHERE a.oid = o.opcmethod)))
  FROM pg_opclass o JOIN pg_namespace n ON n.oid = o.opcnamespace
  WHERE o.opcowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_opclass'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER OPERATOR FAMILY %s OWNER TO app_owner'\'', format('\''%I.%I USING %I'\'', n.nspname, o.opfname, (SELECT a.amname FROM pg_am a WHERE a.oid = o.opfmethod)))
  FROM pg_opfamily o JOIN pg_namespace n ON n.oid = o.opfnamespace
  WHERE o.opfowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_opfamily'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER LARGE OBJECT %s OWNER TO app_owner'\'', l.oid)
  FROM pg_largeobject_metadata l WHERE l.lomowner = '\''app'\''::regrole
\gexec
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_extension WHERE extname = '\''postgis_topology'\'') THEN
    GRANT USAGE ON SCHEMA topology TO app_owner;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE topology.topology, topology.layer TO app_owner;
    GRANT USAGE, SELECT ON SEQUENCE topology.topology_id_seq TO app_owner;
    GRANT USAGE ON SCHEMA topology TO app_runtime;
    GRANT SELECT ON TABLE topology.topology, topology.layer TO app_runtime;
  END IF;
END $$;
COMMIT;' | psql -X -q -v ON_ERROR_STOP=1 -h db -U app -d app && printf '%s\n' 'SET search_path = pg_catalog;
SELECT CASE c.relkind WHEN '\''S'\'' THEN '\''SEQUENCE SET '\'' ELSE '\''TABLE DATA '\'' END
    || n.nspname || '\'' '\'' || c.relname || '\'' '\'' || pg_get_userbyid(c.relowner)
  FROM pg_extension e CROSS JOIN LATERAL unnest(e.extconfig) AS x(oid)
  JOIN pg_class c ON c.oid = x.oid JOIN pg_namespace n ON n.oid = c.relnamespace;' | psql -X -q -v ON_ERROR_STOP=1 -At -h db -U app -d app > "$d/extension-tables" && { awk 'FILENAME == ARGV[1] { t[$0]; next } { e = $0; sub(/^[^ ]+ [^ ]+ [^ ]+ /, "", e) } (e in t) == 0' "$d/extension-tables" "$d/toc" | grep -vE '^[0-9]+; [0-9]+ [0-9]+ (SCHEMA|EXTENSION|COMMENT - EXTENSION|COMMENT - SCHEMA|ACL|DEFAULT ACL) ' || true; } > "$d/owner" && PGPASSWORD="$OPSCREW_OWNER_PASSWORD" pg_restore -h db -U app_owner -d app --no-owner --single-transaction -L "$d/owner" /tmp/d.dump && { grep -E '^[0-9]+; [0-9]+ [0-9]+ (ACL|DEFAULT ACL) ' "$d/toc"; awk 'FILENAME == ARGV[1] { t[$0]; next } { e = $0; sub(/^[^ ]+ [^ ]+ [^ ]+ /, "", e) } (e in t) == 1' "$d/extension-tables" "$d/toc"; true; } > "$d/last" && pg_restore -h db -U app -d app --single-transaction -L "$d/last" /tmp/d.dump && printf '%s\n' 'BEGIN;
SET LOCAL search_path = pg_catalog;
ALTER DATABASE app OWNER TO app_owner;
SELECT format('\''ALTER SCHEMA %I OWNER TO app_owner'\'', n.nspname) FROM pg_namespace n
  WHERE n.nspowner IN ('\''app'\''::regrole, '\''pg_database_owner'\''::regrole) AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\''
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_namespace'\''::regclass AND d.objid = n.oid AND d.deptype = '\''e'\'')
  AND (n.nspname = '\''public'\'' OR NOT EXISTS (SELECT FROM pg_extension e JOIN pg_available_extension_versions v ON v.name = e.extname AND v.version = e.extversion WHERE e.extnamespace = n.oid AND v.schema = n.nspname))
UNION ALL
SELECT format('\''ALTER %s %s OWNER TO app_owner'\'', CASE c.relkind WHEN '\''v'\'' THEN '\''VIEW'\'' WHEN '\''m'\'' THEN '\''MATERIALIZED VIEW'\'' WHEN '\''S'\'' THEN '\''SEQUENCE'\'' WHEN '\''f'\'' THEN '\''FOREIGN TABLE'\'' ELSE '\''TABLE'\'' END, c.oid::regclass)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND c.relkind IN ('\''r'\'', '\''p'\'', '\''v'\'', '\''m'\'', '\''f'\'', '\''S'\'')
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_class'\''::regclass AND d.objid = c.oid AND (d.deptype = '\''e'\'' OR c.relkind = '\''S'\'' AND d.deptype IN ('\''a'\'', '\''i'\'')))
UNION ALL
SELECT format('\''ALTER ROUTINE %s OWNER TO app_owner'\'', o.oid::regprocedure)
  FROM pg_proc o JOIN pg_namespace n ON n.oid = o.pronamespace
  WHERE o.proowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_proc'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER TYPE %s OWNER TO app_owner'\'', o.oid::regtype)
  FROM pg_type o JOIN pg_namespace n ON n.oid = o.typnamespace
  WHERE o.typowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_type'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'') AND o.typtype IN ('\''c'\'', '\''d'\'', '\''e'\'', '\''m'\'', '\''r'\'') AND (o.typtype <> '\''c'\'' OR (SELECT c.relkind FROM pg_class c WHERE c.oid = o.typrelid) = '\''c'\'') AND (o.typtype <> '\''m'\'' OR current_setting('\''server_version_num'\'')::int < 170000)
UNION ALL
SELECT format('\''ALTER COLLATION %s OWNER TO app_owner'\'', o.oid::regcollation)
  FROM pg_collation o JOIN pg_namespace n ON n.oid = o.collnamespace
  WHERE o.collowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_collation'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER STATISTICS %s OWNER TO app_owner'\'', format('\''%I.%I'\'', n.nspname, o.stxname))
  FROM pg_statistic_ext o JOIN pg_namespace n ON n.oid = o.stxnamespace
  WHERE o.stxowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_statistic_ext'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER TEXT SEARCH CONFIGURATION %s OWNER TO app_owner'\'', o.oid::regconfig)
  FROM pg_ts_config o JOIN pg_namespace n ON n.oid = o.cfgnamespace
  WHERE o.cfgowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_ts_config'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER TEXT SEARCH DICTIONARY %s OWNER TO app_owner'\'', o.oid::regdictionary)
  FROM pg_ts_dict o JOIN pg_namespace n ON n.oid = o.dictnamespace
  WHERE o.dictowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_ts_dict'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER OPERATOR %s OWNER TO app_owner'\'', o.oid::regoperator)
  FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace
  WHERE o.oprowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_operator'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER OPERATOR CLASS %s OWNER TO app_owner'\'', format('\''%I.%I USING %I'\'', n.nspname, o.opcname, (SELECT a.amname FROM pg_am a WHERE a.oid = o.opcmethod)))
  FROM pg_opclass o JOIN pg_namespace n ON n.oid = o.opcnamespace
  WHERE o.opcowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_opclass'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER OPERATOR FAMILY %s OWNER TO app_owner'\'', format('\''%I.%I USING %I'\'', n.nspname, o.opfname, (SELECT a.amname FROM pg_am a WHERE a.oid = o.opfmethod)))
  FROM pg_opfamily o JOIN pg_namespace n ON n.oid = o.opfnamespace
  WHERE o.opfowner = '\''app'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = '\''pg_opfamily'\''::regclass AND d.objid = o.oid AND d.deptype = '\''e'\'')
UNION ALL
SELECT format('\''ALTER LARGE OBJECT %s OWNER TO app_owner'\'', l.oid)
  FROM pg_largeobject_metadata l WHERE l.lomowner = '\''app'\''::regrole
\gexec
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_extension WHERE extname = '\''postgis_topology'\'') THEN
    GRANT USAGE ON SCHEMA topology TO app_owner;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE topology.topology, topology.layer TO app_owner;
    GRANT USAGE, SELECT ON SEQUENCE topology.topology_id_seq TO app_owner;
    GRANT USAGE ON SCHEMA topology TO app_runtime;
    GRANT SELECT ON TABLE topology.topology, topology.layer TO app_runtime;
  END IF;
END $$;
REVOKE TEMPORARY ON DATABASE app FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT NOT EXISTS (SELECT FROM pg_default_acl d WHERE d.defaclrole = '\''app_owner'\''::regrole) AS first_grants \gset
\if :first_grants
SELECT format('\''GRANT USAGE ON SCHEMA %I TO app_runtime'\'', n.nspname) FROM pg_namespace n
  WHERE n.nspowner = '\''app_owner'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\''
UNION ALL
SELECT CASE c.relkind WHEN '\''S'\'' THEN format('\''GRANT USAGE, SELECT ON SEQUENCE %s TO app_runtime'\'', c.oid::regclass)
  ELSE format('\''GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO app_runtime'\'', c.oid::regclass) END
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relowner = '\''app_owner'\''::regrole AND n.nspname <> '\''information_schema'\'' AND n.nspname !~ '\''^pg_'\'' AND c.relkind IN ('\''r'\'', '\''p'\'', '\''v'\'', '\''m'\'', '\''f'\'', '\''S'\'')
UNION ALL
SELECT format('\''GRANT SELECT, UPDATE ON LARGE OBJECT %s TO app_runtime'\'', l.oid)
  FROM pg_largeobject_metadata l WHERE l.lomowner = '\''app_owner'\''::regrole
\gexec
\endif
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner GRANT USAGE ON SCHEMAS TO app_runtime;
COMMIT;' | psql -X -q -v ON_ERROR_STOP=1 -h db -U app -d app )
