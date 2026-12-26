<?php
/**
 * WordPress's configuration for OpsCrew's WordPress template. It holds no secret: every value comes
 * from the app's environment, which OpsCrew fills (the secrets from its vault).
 *
 * The database: OpsCrew gives the app its MariaDB as DATABASE_URL
 * (`mysql://<user>:<password>@<host>:<port>/<database>`) and, to an app that reads them one by
 * one, as DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD. WordPress's image reads
 * WORDPRESS_DB_* instead, so this file reads OpsCrew's names: the DB_* variables when DB_HOST is
 * set, else DATABASE_URL, never a mix of the two.
 *
 * Based on the image's wp-config-docker.php and WordPress's wp-config-sample.php:
 * https://github.com/docker-library/wordpress/blob/d38e80ec84af46800d5032344db39351c0bdd5fe/latest/php8.3/apache/wp-config-docker.php
 */

if ( '' !== (string) getenv( 'DB_HOST' ) ) {
	$opscrew_db = array(
		'host' => (string) getenv( 'DB_HOST' ),
		'port' => (string) getenv( 'DB_PORT' ),
		'path' => (string) getenv( 'DB_NAME' ),
		'user' => (string) getenv( 'DB_USER' ),
		'pass' => (string) getenv( 'DB_PASSWORD' ),
	);
} else {
	// Each part URL-decoded; an IPv6 host keeps its brackets, which wpdb::parse_db_host() reads.
	$opscrew_db = parse_url( (string) getenv( 'DATABASE_URL' ) );
	$opscrew_db = is_array( $opscrew_db ) ? array_map( 'rawurldecode', array_map( 'strval', $opscrew_db ) ) : array();
	$opscrew_db['path'] = ltrim( $opscrew_db['path'] ?? '', '/' );
}

define( 'DB_NAME', $opscrew_db['path'] ?? '' );
define( 'DB_USER', $opscrew_db['user'] ?? '' );
define( 'DB_PASSWORD', $opscrew_db['pass'] ?? '' );
// wpdb::parse_db_host() reads a port after the host, as `host:3306`.
define( 'DB_HOST', ( $opscrew_db['host'] ?? '' ) . ( '' === ( $opscrew_db['port'] ?? '' ) ? '' : ':' . $opscrew_db['port'] ) );
define( 'DB_CHARSET', 'utf8mb4' );
define( 'DB_COLLATE', '' );

// The authentication keys and salts, from the variables the image's own configuration reads. One
// left unset makes WordPress keep a random value in its database instead (wp_salt()).
foreach ( array(
	'AUTH_KEY'         => 'WORDPRESS_AUTH_KEY',
	'SECURE_AUTH_KEY'  => 'WORDPRESS_SECURE_AUTH_KEY',
	'LOGGED_IN_KEY'    => 'WORDPRESS_LOGGED_IN_KEY',
	'NONCE_KEY'        => 'WORDPRESS_NONCE_KEY',
	'AUTH_SALT'        => 'WORDPRESS_AUTH_SALT',
	'SECURE_AUTH_SALT' => 'WORDPRESS_SECURE_AUTH_SALT',
	'LOGGED_IN_SALT'   => 'WORDPRESS_LOGGED_IN_SALT',
	'NONCE_SALT'       => 'WORDPRESS_NONCE_SALT',
) as $opscrew_constant => $opscrew_variable ) {
	$opscrew_value = getenv( $opscrew_variable );
	if ( is_string( $opscrew_value ) && '' !== $opscrew_value ) {
		define( $opscrew_constant, $opscrew_value );
	}
}

unset( $opscrew_db, $opscrew_constant, $opscrew_variable, $opscrew_value );

$table_prefix = 'wp_';

// No core updates from WordPress itself: one inside the container would upgrade the database, and
// the next deploy would put the pinned, older code back on top of it. New versions come through
// the template's pin (https://developer.wordpress.org/advanced-administration/wordpress/wp-config/,
// WP_AUTO_UPDATE_CORE).
define( 'WP_AUTO_UPDATE_CORE', false );
// Nor by hand: nobody has the right to update WordPress itself, so its dashboard doesn't offer it.
// Plugins and themes have rights of their own. Hooked as opscrew-smtp.php hooks its own.
$GLOBALS['wp_filter']['map_meta_cap'][10][] = array(
	'function'      => static function ( $caps, $cap ) {
		return 'update_core' === $cap ? array( 'do_not_allow' ) : $caps;
	},
	'accepted_args' => 2,
);
// To those without the right, WordPress says to ask the site's administrator for the update.
$GLOBALS['wp_filter']['admin_head'][10][] = array(
	'function'      => static function () {
		remove_action( 'admin_notices', 'update_nag', 3 );
	},
	'accepted_args' => 0,
);

// Plugins, themes and languages are written to wp-content directly. WordPress tests that by the
// owner of its own code, which is root here, and would ask for an FTP login instead.
define( 'FS_METHOD', 'direct' );

// OpsCrew's edge ends TLS and forwards plain HTTP with X-Forwarded-Proto, as the image's own
// configuration expects (https://developer.wordpress.org/advanced-administration/security/https/#using-a-reverse-proxy).
// The header is only compared, never written out.
if ( isset( $_SERVER['HTTP_X_FORWARDED_PROTO'] ) && false !== strpos( $_SERVER['HTTP_X_FORWARDED_PROTO'], 'https' ) ) {
	$_SERVER['HTTPS'] = 'on';
}

// SMTP from the app's variables, hooked on phpmailer_init. A direct request for wp-config.php
// answers an empty 200: ABSPATH isn't defined then, so opscrew-smtp.php stops the script before
// anything else runs.
require_once '/usr/src/opscrew-smtp.php';

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
