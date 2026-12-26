<?php
/**
 * OpsCrew's release command for WordPress. While the site has no user it installs WordPress and
 * creates the first administrator; after an update it upgrades the database; otherwise it changes
 * nothing. It never prints a password.
 *
 * It calls WordPress's own wp_install() and wp_upgrade()
 * (https://github.com/WordPress/WordPress/blob/7.1.5/wp-admin/includes/upgrade.php).
 */

if ( 'cli' !== PHP_SAPI ) {
	exit;
}

/**
 * Ends the release with a plain reason.
 *
 * @param string $reason What went wrong, with no secret in it.
 */
function opscrew_fail( $reason ) {
	fwrite( STDERR, 'error: ' . $reason . "\n" );
	exit( 1 );
}

/**
 * Takes the place of WordPress's own, which mails the address and the user name: a release doesn't
 * wait for a mail server.
 */
function wp_new_blog_notification() {}

// WordPress loads no plugins while it installs, so a broken one can't stop a release.
define( 'WP_INSTALLING', true );
// wp_install() saves this address. It is set only here, so the dashboard can change it later.
define( 'WP_SITEURL', rtrim( (string) getenv( 'WORDPRESS_SITE_URL' ), '/' ) );

// WordPress ends with a page of HTML when it can't reach its database; the log gets one line.
ob_start();
register_shutdown_function(
	static function () {
		if ( ! defined( 'OPSCREW_LOADED' ) ) {
			while ( ob_get_level() > 0 ) {
				ob_end_clean();
			}
			opscrew_fail( 'WordPress did not load. Check that its database runs.' );
		}
	}
);
require __DIR__ . '/wp-load.php';
define( 'OPSCREW_LOADED', true );
ob_end_clean();
require_once ABSPATH . 'wp-admin/includes/upgrade.php';

$opscrew_users = null !== $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $wpdb->esc_like( $wpdb->users ) ) );
if ( $opscrew_users && '' === $wpdb->last_error ) {
	$opscrew_users = null !== $wpdb->get_var( "SELECT ID FROM {$wpdb->users} LIMIT 1" );
}
// An unanswered question is no empty site.
if ( '' !== $wpdb->last_error ) {
	opscrew_fail( 'The database did not answer. Check that it runs.' );
}

if ( $opscrew_users ) {
	if ( (int) get_option( 'db_version' ) >= (int) $wp_db_version ) {
		echo "WordPress is already installed.\n";
		exit( 0 );
	}
	wp_upgrade();
	wp_cache_flush();
	if ( (int) get_option( 'db_version' ) < (int) $wp_db_version ) {
		opscrew_fail( 'WordPress could not upgrade its database.' );
	}
	echo "WordPress's database is upgraded.\n";
	exit( 0 );
}

$opscrew_user     = (string) getenv( 'WORDPRESS_ADMIN_USERNAME' );
$opscrew_email    = (string) getenv( 'WORDPRESS_ADMIN_EMAIL' );
$opscrew_password = (string) getenv( 'WORDPRESS_ADMIN_PASSWORD' );
$opscrew_host     = (string) parse_url( WP_SITEURL, PHP_URL_HOST );
if ( '' === $opscrew_host ) {
	opscrew_fail( 'The site address must be a full address, such as https://blog.example.com.' );
}
// The checks of WordPress's own install form.
if ( '' === $opscrew_user || sanitize_user( $opscrew_user, true ) !== $opscrew_user ) {
	opscrew_fail( 'The admin username may have only letters, numbers, spaces and _ . - @.' );
}
if ( ! is_email( $opscrew_email ) ) {
	opscrew_fail( 'The admin email must be a valid email address.' );
}
if ( strlen( $opscrew_password ) < 8 ) {
	opscrew_fail( 'The first admin password must have at least 8 characters.' );
}

// wp_install() asks the site itself whether pretty addresses work, before the site runs. They do, by
// the image's .htaccess, so they are set below as wp_install() would.
add_filter(
	'pre_http_request',
	static function () {
		return new WP_Error( 'opscrew', 'The site does not run yet.' );
	}
);
wp_install( $opscrew_host, $opscrew_user, $opscrew_email, true, '', $opscrew_password );
$wp_rewrite->set_permalink_structure( '/%year%/%monthnum%/%day%/%postname%/' );
$wp_rewrite->flush_rules( false );

wp_cache_flush();
$opscrew_admin = username_exists( $opscrew_user );
if ( ! $opscrew_admin || ! user_can( $opscrew_admin, 'manage_options' ) ) {
	opscrew_fail( 'WordPress could not finish its installation.' );
}
echo "WordPress is installed.\n";
