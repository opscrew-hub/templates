<?php
/**
 * OpsCrew's health route for Flarum: 200 once Flarum's code is in place and the database in
 * config.php answers, before Flarum's install has filled the database and after. It reads no
 * request value and writes only `ok` or `unavailable`.
 *
 * Flarum has no health route of its own, and until it is installed every page fails: it boots as
 * installed whenever config.php exists and reads its settings table first
 * (https://github.com/flarum/framework/blob/v2.0.2/framework/core/src/Foundation/InstalledApp.php,
 * needsUpdate()). So this route doesn't boot Flarum: it loads Composer's autoloader, checks that
 * Flarum's application class is there, and asks the database for `SELECT 1`. It answers 503 while
 * the database is down.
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
	$pdo->query( 'SELECT 1' );
} catch ( Throwable $error ) {
	http_response_code( 503 );
	echo 'unavailable';
	exit;
}

echo 'ok';
