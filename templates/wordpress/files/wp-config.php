<?php
/**
 * WordPress's configuration for OpsCrew's WordPress template. It holds no secret: every value comes
 * from the app's environment, which OpsCrew fills (the secrets from its vault).
 *
 * The database: OpsCrew gives the app its MariaDB as DATABASE_URL
 * (`mysql://<user>:<password>@<host>:<port>/<database>`) and, to an app that reads them one by
 * one, as DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD. WordPress's image reads
 * WORDPRESS_DB_* instead, so this file reads OpsCrew's names: each setting from its own variable
 * when that is set, else from DATABASE_URL.
 *
 * Based on the image's wp-config-docker.php and WordPress's wp-config-sample.php:
 * https://github.com/docker-library/wordpress/blob/d38e80ec84af46800d5032344db39351c0bdd5fe/latest/php8.3/apache/wp-config-docker.php
 */

$opscrew_url = parse_url( (string) getenv( 'DATABASE_URL' ) );
if ( ! is_array( $opscrew_url ) ) {
	$opscrew_url = array();
}

/** A database setting: its own variable when set, else its part of DATABASE_URL, else empty. */
$opscrew_db = static function ( $part, $name ) use ( $opscrew_url ) {
	$value = getenv( $name );
	if ( is_string( $value ) && '' !== $value ) {
		return $value;
	}
	if ( ! isset( $opscrew_url[ $part ] ) ) {
		return '';
	}
	$value = (string) $opscrew_url[ $part ];
	return rawurldecode( 'path' === $part ? ltrim( $value, '/' ) : $value );
};

$opscrew_host = $opscrew_db( 'host', 'DB_HOST' );
$opscrew_port = $opscrew_db( 'port', 'DB_PORT' );

define( 'DB_NAME', $opscrew_db( 'path', 'DB_NAME' ) );
define( 'DB_USER', $opscrew_db( 'user', 'DB_USER' ) );
define( 'DB_PASSWORD', $opscrew_db( 'pass', 'DB_PASSWORD' ) );
// wpdb::parse_db_host() reads a port after the host, as `host:3306`.
define( 'DB_HOST', '' === $opscrew_port ? $opscrew_host : $opscrew_host . ':' . $opscrew_port );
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

$table_prefix = 'wp_';

// OpsCrew's edge ends TLS and forwards plain HTTP with X-Forwarded-Proto, as the image's own
// configuration expects (https://developer.wordpress.org/advanced-administration/security/https/#using-a-reverse-proxy).
// The header is only compared, never written out.
if ( isset( $_SERVER['HTTP_X_FORWARDED_PROTO'] ) && false !== strpos( $_SERVER['HTTP_X_FORWARDED_PROTO'], 'https' ) ) {
	$_SERVER['HTTPS'] = 'on';
}

// SMTP from the app's variables, hooked on phpmailer_init.
require_once '/usr/src/opscrew-smtp.php';

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
