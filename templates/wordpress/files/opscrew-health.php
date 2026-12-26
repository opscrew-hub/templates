<?php
/**
 * OpsCrew's health route for WordPress: 200 once WordPress loads, its database holds an
 * installed site and it can write wp-content; an error otherwise. It reads no request value and
 * writes only `ok` or `unavailable`.
 *
 * SHORTINIT stops wp-settings.php right after it has connected to the database: require_wp_db()
 * connects, and wp_set_wpdb_vars() calls dead_db(), a 500, when that failed. The SHORTINIT return
 * comes before the plugins and the theme, so a broken one doesn't fail this route
 * (https://github.com/WordPress/WordPress/blob/7.1.5/wp-settings.php).
 */

define( 'SHORTINIT', true );
require __DIR__ . '/wp-load.php';

header( 'Content-Type: text/plain; charset=utf-8' );
header( 'Cache-Control: no-store' );

// A site that has a user is installed, unless the release command's mark says that its install
// stopped before the end (opscrew-install.php).
$wpdb->suppress_errors();
$opscrew_ready = null !== $wpdb->get_var( "SELECT ID FROM {$wpdb->users} LIMIT 1" )
	&& null === $wpdb->get_var( "SHOW TABLES LIKE '{$wpdb->prefix}opscrew_install'" );
foreach ( array( '', '/plugins', '/themes', '/uploads' ) as $opscrew_folder ) {
	$opscrew_folder = WP_CONTENT_DIR . $opscrew_folder;
	$opscrew_ready  = $opscrew_ready && ( ! file_exists( $opscrew_folder ) || is_writable( $opscrew_folder ) );
}
if ( ! $opscrew_ready ) {
	http_response_code( 503 );
	echo 'unavailable';
	exit;
}
echo 'ok';
