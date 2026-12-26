#!/usr/local/bin/php
<?php
// Lets the app's own database login make tables, before the new version starts. Nextcloud makes and
// changes tables while it runs: when it installs itself, when an app is added from its store and when
// it upgrades. PostgreSQL lets only a table's owner change it, so one login has to make them all, and
// that is the one Nextcloud runs with. It prints no secret.
try {
    [$host, $port] = explode(':', getenv('POSTGRES_HOST'));
    $database = new PDO(
        "pgsql:host=$host;port=$port;dbname=" . getenv('POSTGRES_DB'),
        getenv('POSTGRES_USER'),
        getenv('POSTGRES_PASSWORD'),
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION],
    );
    $database->exec(<<<'SQL'
        DO $$ BEGIN
          IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
            GRANT USAGE, CREATE ON SCHEMA public TO app_runtime;
          END IF;
        END $$
        SQL);
} catch (PDOException $error) {
    fwrite(STDERR, "The database refused the release step: {$error->getMessage()}\n");
    exit(1);
}
