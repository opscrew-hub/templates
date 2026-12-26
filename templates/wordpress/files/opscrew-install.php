<?php
/**
 * OpsCrew's release command for WordPress. While the site has no user it installs WordPress and
 * creates the first administrator; after an update it upgrades the database; otherwise it changes
 * nothing. It never prints a password.
 *
 * The table `wp_opscrew_install` is there while an install runs: a release that finds it removes
 * WordPress's tables and starts over. Without it, nothing is ever removed, and a database that holds
 * only part of a site fails the release and stays as it is.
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
	defined( 'OPSCREW_ENDED' ) || define( 'OPSCREW_ENDED', true );
	while ( ob_get_level() > 0 ) {
		ob_end_clean();
	}
	fwrite( STDERR, 'error: ' . $reason . "\n" );
	exit( 1 );
}

/**
 * Ends the release as done. Every other end fails it (see the shutdown function).
 *
 * @param string $message What the release did.
 */
function opscrew_done( $message ) {
	define( 'OPSCREW_ENDED', true );
	while ( ob_get_level() > 0 ) {
		ob_end_clean();
	}
	echo $message . "\n";
	exit( 0 );
}

/**
 * Ends the release when the last question got no answer: that is neither an empty site nor a damaged
 * one.
 */
function opscrew_check_answer() {
	if ( '' !== $GLOBALS['wpdb']->last_error ) {
		opscrew_fail( 'The database did not answer. Check that it runs.' );
	}
}

/**
 * Takes the place of WordPress's own, which mails the address and the user name: a release doesn't
 * wait for a mail server.
 */
function wp_new_blog_notification() {}

// WordPress loads no plugins while it installs, so a broken one can't stop a release.
define( 'WP_INSTALLING', true );
// With only some of its tables there, as after a stopped install, WordPress would end with a message
// about repairing them. With this, as on its own repair page, it loads.
define( 'WP_REPAIRING', true );
// wp_install() saves this address. It is set only here, so the dashboard can change it later.
define( 'WP_SITEURL', rtrim( (string) getenv( 'WORDPRESS_SITE_URL' ), '/' ) );

// Without its database WordPress ends with a page of HTML and exit code 0, at any point. The log gets
// one line instead, and the release fails unless it reached one of its own ends.
ob_start();
register_shutdown_function(
	static function () {
		if ( ! defined( 'OPSCREW_ENDED' ) ) {
			opscrew_fail(
				defined( 'OPSCREW_LOADED' )
					? 'WordPress stopped before the release was done. Check that its database runs.'
					: 'WordPress did not load. Check that its database runs.'
			);
		}
	}
);
// WordPress's own error page asks the database for its title, so without one it would never end.
// Hooked like this because WordPress isn't loaded yet.
$GLOBALS['wp_filter']['wp_die_handler'][10][] = array(
	'accepted_args' => 0,
	'function'      => static function () {
		return static function () {
			exit;
		};
	},
);
require __DIR__ . '/wp-load.php';
define( 'OPSCREW_LOADED', true );
require_once ABSPATH . 'wp-admin/includes/upgrade.php';

$opscrew_mark   = $wpdb->prefix . 'opscrew_install';
$opscrew_tables = $wpdb->get_col( $wpdb->prepare( 'SHOW TABLES LIKE %s', $wpdb->esc_like( $wpdb->prefix ) . '%' ) );
$opscrew_users  = in_array( $wpdb->users, $opscrew_tables, true )
	&& null !== $wpdb->get_var( "SELECT ID FROM {$wpdb->users} LIMIT 1" );
opscrew_check_answer();

$opscrew_stopped = in_array( $opscrew_mark, $opscrew_tables, true );
$opscrew_part    = 'The database holds only part of a WordPress site, so nothing was changed. Restore a snapshot.';
if ( $opscrew_users && ! $opscrew_stopped ) {
	// WordPress would make missing settings again with their defaults.
	$opscrew_version = in_array( $wpdb->options, $opscrew_tables, true ) ? get_option( 'db_version' ) : false;
	opscrew_check_answer();
	if ( ! $opscrew_version ) {
		opscrew_fail( $opscrew_part );
	}
	if ( (int) $opscrew_version >= (int) $wp_db_version ) {
		opscrew_done( 'WordPress is already installed.' );
	}
	wp_upgrade();
	wp_cache_flush();
	if ( (int) get_option( 'db_version' ) < (int) $wp_db_version ) {
		opscrew_fail( 'WordPress could not upgrade its database.' );
	}
	opscrew_done( "WordPress's database is upgraded." );
}
if ( $opscrew_stopped ) {
	// A site imported over a stopped install is there to stay. An install makes one user and three posts.
	foreach ( array_intersect( array( $wpdb->users, $wpdb->posts ), $opscrew_tables ) as $opscrew_table ) {
		$opscrew_more = $wpdb->get_var( $wpdb->prepare( 'SELECT ID FROM %i WHERE ID > 3 LIMIT 1', $opscrew_table ) );
		opscrew_check_answer();
		if ( null !== $opscrew_more ) {
			opscrew_fail( "The database holds a site beside a stopped install, so nothing was changed. To keep the site, remove the table $opscrew_mark and deploy again." );
		}
	}
} else {
	// No user, but content: a site that lost tables, never a new one.
	foreach ( $opscrew_tables as $opscrew_table ) {
		$opscrew_row = $wpdb->get_var( $wpdb->prepare( 'SELECT 1 FROM %i LIMIT 1', $opscrew_table ) );
		opscrew_check_answer();
		if ( null !== $opscrew_row ) {
			opscrew_fail( $opscrew_part );
		}
	}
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

if ( $opscrew_stopped ) {
	fwrite( STDOUT, "An install stopped before its end; starting over.\n" );
	// The mark last, so a stop in between still starts over.
	foreach ( array_diff( $opscrew_tables, array( $opscrew_mark ) ) as $opscrew_table ) {
		if ( false === $wpdb->query( $wpdb->prepare( 'DROP TABLE %i', $opscrew_table ) ) ) {
			break;
		}
	}
	wp_cache_flush();
} else {
	$wpdb->query( $wpdb->prepare( 'CREATE TABLE %i (id INT)', $opscrew_mark ) );
}
if ( '' !== $wpdb->last_error ) {
	opscrew_fail( 'WordPress could not prepare its database.' );
}

// wp_install() asks the site itself whether pretty addresses work, before the site runs. They do, by
// the image's .htaccess, so they are set below as wp_install() would.
add_filter(
	'pre_http_request',
	static function () {
		return new WP_Error( 'opscrew', 'The site does not run yet.' );
	}
);
wp_install( $opscrew_host, $opscrew_user, $opscrew_email, true, '', wp_slash( $opscrew_password ) );
$wp_rewrite->set_permalink_structure( '/%year%/%monthnum%/%day%/%postname%/' );
$wp_rewrite->flush_rules( false );

wp_cache_flush();
$opscrew_admin = username_exists( $opscrew_user );
if ( ! $opscrew_admin || ! user_can( $opscrew_admin, 'manage_options' ) ) {
	opscrew_fail( 'WordPress could not finish its installation.' );
}
// With the mark left there, the next release would start over.
if ( false === $wpdb->query( $wpdb->prepare( 'DROP TABLE %i', $opscrew_mark ) ) ) {
	opscrew_fail( 'WordPress could not finish its installation.' );
}
opscrew_done( 'WordPress is installed.' );
