<?php
/**
 * OpsCrew's release command for Flarum. On an empty database it installs Flarum and creates its first
 * administrator; after an update it runs Flarum's migrations; otherwise it changes nothing. It never
 * prints a password.
 *
 * config.php is already in place, so Flarum counts itself installed and `php flarum install` isn't
 * there. The install below runs that command's own steps, in the order of
 * https://github.com/flarum/framework/blob/v2.0.2/framework/core/src/Install/Installation.php,
 * without the one that writes config.php. The table `opscrew_install` is there while an install runs:
 * a release that finds it empties the database and starts over. Only a database without any table gets
 * it, and nothing is ever removed without it or once the database holds a forum.
 */

use Flarum\Foundation\Application;
use Flarum\Foundation\Paths;
use Flarum\Foundation\UninstalledSite;
use Flarum\Install\AdminUser;
use Flarum\Install\BaseUrl;
use Flarum\Install\DatabaseConfig;
use Flarum\Install\Steps;

chdir( __DIR__ );
require __DIR__ . '/vendor/autoload.php';
$config = require __DIR__ . '/config.php';

try {
	$settings = $config['database'];
	$database = new DatabaseConfig(
		$settings['driver'],
		$settings['host'],
		$settings['port'],
		$settings['database'],
		null,
		$settings['username'],
		$settings['password'],
		$settings['prefix']
	);
	$db       = null;
	( new Steps\ConnectToDatabase(
		$database,
		static function ( $connection ) use ( &$db ): void {
			$db = $connection;
		},
		__DIR__
	) )->run();

	// The version whose release finished. `migrate` alone already writes Flarum's own version, so an
	// update that stopped after it would otherwise look done.
	$finished = static function () use ( $db ): void {
		$db->table( 'settings' )->updateOrInsert(
			array( 'key' => 'opscrew_release' ),
			array( 'value' => Application::VERSION )
		);
	};

	$schema  = $db->getSchemaBuilder();
	$has     = static function ( string $table, string $column, string $operator, $value ) use ( $db, $schema ): bool {
		return $schema->hasTable( $table ) && $db->table( $table )->where( $column, $operator, $value )->exists();
	};
	$users   = $has( 'users', 'id', '>', 0 );
	$stopped = $schema->hasTable( 'opscrew_install' );
	if ( $stopped && $has( 'settings', 'key', '=', 'opscrew_release' ) ) {
		// That install was done, all but removing the mark.
		$stopped = false;
	}
	// An install makes one user and no discussion.
	if ( $stopped && ( $has( 'users', 'id', '>', 1 ) || $has( 'discussions', 'id', '>', 0 ) ) ) {
		throw new RuntimeException( 'The database holds a forum beside a stopped install, so nothing was changed. To keep the forum, remove the table opscrew_install and deploy again.' );
	}
	if ( ! $stopped && ! $users && array() !== $db->select( 'SHOW TABLES' ) ) {
		throw new RuntimeException( 'The database holds only part of a Flarum forum, so nothing was changed. Restore a snapshot.' );
	}
	if ( ! $stopped && $users ) {
		$schema->dropIfExists( 'opscrew_install' );
		$versions = $db->table( 'settings' )->whereIn( 'key', array( 'version', 'opscrew_release' ) )->pluck( 'value' )->all();
		if ( array( Application::VERSION, Application::VERSION ) === $versions ) {
			echo "Flarum is already installed.\n";
			exit( 0 );
		}
		// https://docs.flarum.org/update. `assets:publish` takes more than PHP's usual 128 MB.
		foreach ( array( 'migrate', 'assets:publish', 'cache:clear' ) as $command ) {
			passthru( 'php -d memory_limit=512M flarum ' . $command, $code );
			if ( 0 !== $code ) {
				exit( 1 );
			}
		}
		$finished();
		echo 'Flarum is updated to ' . Application::VERSION . ".\n";
		exit( 0 );
	}

	$url = BaseUrl::fromString( $config['url'] );
	if ( strlen( (string) getenv( 'FLARUM_ADMIN_PASSWORD' ) ) < 8 ) {
		throw new RuntimeException( 'The first admin password must have at least 8 characters.' );
	}
	$admin = new AdminUser(
		(string) getenv( 'FLARUM_ADMIN_USERNAME' ),
		(string) getenv( 'FLARUM_ADMIN_PASSWORD' ),
		(string) getenv( 'FLARUM_ADMIN_EMAIL' )
	);
	$paths = new Paths(
		array(
			'base'    => __DIR__,
			'public'  => __DIR__ . '/public',
			'storage' => __DIR__ . '/storage',
		)
	);
	if ( $stopped ) {
		echo "An install stopped before its end; starting over.\n";
		$schema->dropAllTables();
	}
	$schema->create(
		'opscrew_install',
		static function ( $table ): void {
			$table->increments( 'id' );
		}
	);
	( new UninstalledSite( $paths, (string) $url ) )->bootApp();
	foreach ( array(
		new Steps\RunMigrations( $db, $database, $paths->vendor . '/flarum/core/migrations' ),
		new Steps\WriteSettings( $db, array( 'mail_from' => $url->toEmail( 'noreply' ) ) ),
		new Steps\PublishAssets( $paths->vendor, $paths->public . '/assets' ),
		new Steps\EnableBundledExtensions( $db, $paths->vendor, $paths->public . '/assets' ),
		new Steps\CreateAdminUser( $db, $admin ),
	) as $step ) {
		echo $step->getMessage(), "\n";
		$step->run();
	}
	$finished();
	$schema->drop( 'opscrew_install' );
	echo "Flarum is installed.\n";
} catch ( Throwable $error ) {
	// The first cause: a database error on top of it would quote its whole query.
	while ( $error->getPrevious() ) {
		$error = $error->getPrevious();
	}
	fwrite( STDERR, 'error: ' . $error->getMessage() . "\n" );
	exit( 1 );
}
