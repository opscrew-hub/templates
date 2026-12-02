<?php
/**
 * SMTP for OpsCrew's WordPress template: points WordPress's PHPMailer at the SMTP server the app's
 * variables name. It holds no secret: the login's password comes from SMTP_PASSWORD, which
 * OpsCrew's vault fills. Without SMTP_HOST it changes nothing and WordPress keeps PHP's mail().
 *
 * wp-config.php loads it, from outside the served folder and the kept wp-content: a must-use
 * plugin in wp-content would sit in the volume OpsCrew keeps, which the image never updates once
 * it holds files. Hooked on `phpmailer_init`, which wp_mail() fires before each message
 * (https://github.com/WordPress/WordPress/blob/7.1.5/wp-includes/pluggable.php).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Sends WordPress's mail through the SMTP server in SMTP_HOST, SMTP_PORT and SMTP_SECURE (`tls`
 * for STARTTLS, `ssl` for implicit TLS, anything else for none), from SMTP_FROM, logged in as
 * SMTP_USERNAME with SMTP_PASSWORD when a user name is set.
 *
 * @param PHPMailer\PHPMailer\PHPMailer $phpmailer The PHPMailer instance wp_mail() sends with.
 */
function opscrew_smtp( $phpmailer ) {
	$host = (string) getenv( 'SMTP_HOST' );
	if ( '' === $host ) {
		return;
	}
	$phpmailer->isSMTP();
	$phpmailer->Host = $host;

	$port = (int) getenv( 'SMTP_PORT' );
	if ( $port > 0 ) {
		$phpmailer->Port = $port;
	}

	// `none`, and only exactly that, turns TLS off, even the STARTTLS PHPMailer tries on its own.
	// `tls` and `ssl` are PHPMailer's ENCRYPTION_STARTTLS and ENCRYPTION_SMTPS. Any other value keeps
	// PHPMailer's defaults (STARTTLS whenever the server offers it), so a typo never sends the
	// password in clear text. The instance is reused across messages, so each case sets both.
	$secure = (string) getenv( 'SMTP_SECURE' );
	if ( 'none' === $secure ) {
		$phpmailer->SMTPSecure  = '';
		$phpmailer->SMTPAutoTLS = false;
	} elseif ( 'tls' === $secure || 'ssl' === $secure ) {
		$phpmailer->SMTPSecure  = $secure;
		$phpmailer->SMTPAutoTLS = true;
	} else {
		$phpmailer->SMTPSecure  = '';
		$phpmailer->SMTPAutoTLS = true;
	}

	$username = (string) getenv( 'SMTP_USERNAME' );
	if ( '' !== $username ) {
		$phpmailer->SMTPAuth = true;
		$phpmailer->Username = $username;
		$phpmailer->Password = (string) getenv( 'SMTP_PASSWORD' );
	}

	// wp_mail() makes PHPMailer throw on a bad address, so only a valid one is set.
	$from = (string) getenv( 'SMTP_FROM' );
	if ( '' !== $from && is_email( $from ) ) {
		$phpmailer->setFrom( $from, $phpmailer->FromName, false );
	}
}

// Before WordPress loads its hooks (wp-config.php runs first), a callback goes into $wp_filter,
// which WordPress turns into its hooks when it loads them (WP_Hook::build_preinitialized_hooks(),
// https://github.com/WordPress/WordPress/blob/7.1.5/wp-includes/plugin.php).
if ( function_exists( 'add_action' ) ) {
	add_action( 'phpmailer_init', 'opscrew_smtp' );
} else {
	$GLOBALS['wp_filter']['phpmailer_init'][10][] = array(
		'function'      => 'opscrew_smtp',
		'accepted_args' => 1,
	);
}
