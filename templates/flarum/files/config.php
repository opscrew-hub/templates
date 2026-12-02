<?php
/**
 * Flarum's configuration for OpsCrew's Flarum template. It holds no secret: every value comes from
 * the app's environment, which OpsCrew fills (the database's password from its vault).
 *
 * The database: OpsCrew gives the app its MariaDB as DATABASE_URL
 * (`mysql://<user>:<password>@<host>:<port>/<database>`) and, to an app that reads them one by
 * one, as DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD. Flarum reads its database from this
 * file, so it reads OpsCrew's names: the DB_* variables when DB_HOST is set, else DATABASE_URL,
 * never a mix of the two. The forum's address is FLARUM_URL.
 *
 * The keys are the ones Flarum's installer writes
 * (https://github.com/flarum/framework/blob/v2.0.2/framework/core/src/Install/Steps/StoreConfig.php
 * and Install/DatabaseConfig.php), with `mariadb` as the driver: Flarum treats MySQL and MariaDB
 * as two drivers (https://docs.flarum.org/install#server-requirements).
 */

return ( static function (): array {
	if ( '' !== (string) getenv( 'DB_HOST' ) ) {
		$db = array(
			'host' => (string) getenv( 'DB_HOST' ),
			'port' => (string) getenv( 'DB_PORT' ),
			'path' => (string) getenv( 'DB_NAME' ),
			'user' => (string) getenv( 'DB_USER' ),
			'pass' => (string) getenv( 'DB_PASSWORD' ),
		);
	} else {
		// Each part URL-decoded.
		$db = parse_url( (string) getenv( 'DATABASE_URL' ) );
		$db = is_array( $db ) ? array_map( 'rawurldecode', array_map( 'strval', $db ) ) : array();
		$db['path'] = ltrim( $db['path'] ?? '', '/' );
	}

	return array(
		'debug'    => false,
		'database' => array(
			'driver'         => 'mariadb',
			// An IPv6 address without the brackets a URL puts around it.
			'host'           => trim( $db['host'] ?? '', '[]' ),
			'port'           => (int) ( $db['port'] ?? '' ) ?: 3306,
			'database'       => $db['path'] ?? '',
			'username'       => $db['user'] ?? '',
			'password'       => $db['pass'] ?? '',
			'charset'        => 'utf8mb4',
			'collation'      => 'utf8mb4_unicode_ci',
			'prefix'         => '',
			'prefix_indexes' => true,
			'engine'         => 'InnoDB',
			'strict'         => false,
		),
		'url'      => (string) getenv( 'FLARUM_URL' ),
		'paths'    => array(
			'api'   => 'api',
			'admin' => 'admin',
		),
		'headers'  => array(
			// Not the installer's default: the forum doesn't announce its software.
			'poweredByHeader' => false,
			'referrerPolicy'  => 'same-origin',
		),
		// The installer's default: jobs, mail among them, run within the request.
		'queue'    => array( 'driver' => 'sync' ),
	);
} )();
