<?php
/**
 * OpsCrew's health route for WordPress: 200 once WordPress loads and reaches its database, before
 * the install wizard has run and after it. It reads no request value and writes only `ok`.
 *
 * SHORTINIT stops wp-settings.php right after it has connected to the database: require_wp_db()
 * connects, and wp_set_wpdb_vars() calls dead_db(), a 500, when that failed. The SHORTINIT return
 * comes before wp_not_installed(), the redirect to the install wizard
 * (https://github.com/WordPress/WordPress/blob/7.1.5/wp-settings.php).
 */

define( 'SHORTINIT', true );
require __DIR__ . '/wp-load.php';

header( 'Content-Type: text/plain; charset=utf-8' );
header( 'Cache-Control: no-store' );
echo 'ok';
