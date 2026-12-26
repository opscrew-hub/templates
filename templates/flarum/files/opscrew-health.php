<?php
/**
 * OpsCrew's health route for Flarum: 200 once the database in config.php answers and holds an
 * installed forum of this version, and Flarum can write its folders; 503 otherwise. It reads no
 * request value and writes only `ok` or `unavailable`.
 *
 * Flarum has no health route of its own. With another version in its database, Flarum answers every
 * page with its update page. The release command (opscrew-install.php) keeps the table
 * `opscrew_install` while an install runs.
 */

$config = require dirname( __DIR__ ) . '/config.php';
require dirname( __DIR__ ) . '/vendor/autoload.php';

header( 'Content-Type: text/plain; charset=utf-8' );
header( 'Cache-Control: no-store' );

try {
	if ( ! class_exists( Flarum\Foundation\Application::class ) ) {
		throw new RuntimeException( 'Flarum is missing.' );
	}
	$db  = $config['database'];
	$pdo = new PDO(
		sprintf( 'mysql:host=%s;port=%d;dbname=%s', $db['host'], $db['port'], $db['database'] ),
		$db['username'],
		$db['password'],
		array(
			PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
			PDO::ATTR_TIMEOUT => 3,
		)
	);
	if ( false === $pdo->query( 'SELECT 1 FROM users LIMIT 1' )->fetchColumn() ) {
		throw new RuntimeException( 'Flarum is not installed.' );
	}
	if ( false !== $pdo->query( "SHOW TABLES LIKE 'opscrew_install'" )->fetchColumn() ) {
		throw new RuntimeException( 'An install stopped before its end.' );
	}
	$version = $pdo->query( "SELECT value FROM settings WHERE `key` = 'version'" )->fetchColumn();
	if ( Flarum\Foundation\Application::VERSION !== $version ) {
		throw new RuntimeException( 'The database is of another Flarum version.' );
	}
	foreach ( array( 'assets', 'storage/cache', 'storage/logs', 'storage/sessions' ) as $folder ) {
		if ( ! is_writable( dirname( __DIR__ ) . '/data/' . $folder ) ) {
			throw new RuntimeException( 'Flarum cannot write its files.' );
		}
	}
} catch ( Throwable $error ) {
	http_response_code( 503 );
	echo 'unavailable';
	exit;
}

echo 'ok';
