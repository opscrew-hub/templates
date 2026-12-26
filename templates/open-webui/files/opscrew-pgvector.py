# Splits what Open WebUI does with its table of document vectors between OpsCrew's two database
# logins.
#
#   (at build)  Changes Open WebUI's PostgreSQL client: the running app no longer makes that table and
#               its indexes, which its login may not do. A build stops if the client has changed.
#   release     Called by opscrew-release.sh, as the login that may: makes them. Does nothing while
#               the database has no `vector` extension; everything else works without it.
import sys

CLIENT = "/app/backend/open_webui/retrieval/vector/dbs/pgvector.py"
BEFORE = "            # Create the tables if they do not exist\n"
CHANGE = """            from open_webui.env import ENABLE_DB_MIGRATIONS

            if not ENABLE_DB_MIGRATIONS:
                if self.session.execute(text("SELECT to_regclass('document_chunk')")).scalar() is None:
                    raise RuntimeError(
                        "This site's database isn't ready to search in documents: it has no "
                        "`vector` extension, or the site has to be deployed once more."
                    )
                self.iterative_scan_sql = self._iterative_scan_setting(self._vector_index_configuration()[0])
                self.session.commit()
                return

"""

if sys.argv[1:] == ["release"]:
    from open_webui.internal.db import ScopedSession
    from sqlalchemy import text

    if ScopedSession.execute(text("SELECT 1 FROM pg_extension WHERE extname = 'vector'")).scalar():
        ScopedSession.remove()
        from open_webui.retrieval.vector.dbs.pgvector import PgvectorClient

        PgvectorClient()
    else:
        print("OpsCrew: the database has no `vector` extension, so searching in documents stays off.")
else:
    with open(CLIENT, encoding="utf-8") as file:
        source = file.read()
    if source.count(BEFORE) != 1:
        sys.exit("Open WebUI's pgvector client has changed: check opscrew-pgvector.py against it.")
    with open(CLIENT, "w", encoding="utf-8") as file:
        file.write(source.replace(BEFORE, CHANGE + BEFORE))
