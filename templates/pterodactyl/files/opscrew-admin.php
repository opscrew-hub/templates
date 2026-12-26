<?php

/**
 * The two steps of the release command around the Panel's own migrations:
 *
 * - `prepare`, before them: a database with no table at all gets the table `opscrew_install`, which
 *   stays until the first administrator exists. A release that finds it, and nobody's data, empties
 *   the database and starts over, because MySQL keeps half of a stopped migration and the Panel
 *   can't go on from it. Beside the mark, empty tables go with it, whoever made them. Any other
 *   database is left as it is.
 * - `administrator`, after them: creates the first administrator, from PANEL_ADMIN_EMAIL,
 *   PANEL_ADMIN_USERNAME and PANEL_ADMIN_PASSWORD, while the Panel has no user at all. Later runs
 *   change nothing, so a password changed in the Panel stays changed. It uses the action behind the
 *   Panel's own `p:user:make`, without the password on a command line.
 *
 * Any error ends it with exit code 1: the Panel's own handler would print it and end with 0.
 */

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\ValidationException;
use Pterodactyl\Contracts\Users\CreatesUsers;
use Pterodactyl\Models\User;

const MARK = 'opscrew_install';
// What the Panel's migrations and seeders fill themselves.
const FILLED = [MARK, 'migrations', 'nests', 'eggs', 'egg_variables', 'tags', 'taggables'];
// The authors of the eggs the Panel's seeder brings.
const SEEDED = ['support@pterodactyl.io', 'parker@pterodactyl.io'];

/** Whether the Panel's only user is the administrator this script made; it stores names in lower case. */
function onlyOurs(): bool
{
    $users = DB::table('users')->limit(2)->get();

    return $users->count() === 1
        && $users[0]->username === mb_strtolower((string) getenv('PANEL_ADMIN_USERNAME'))
        && password_verify((string) getenv('PANEL_ADMIN_PASSWORD'), (string) $users[0]->password);
}

function prepare(): void
{
    $tables = Schema::getTableListing(DB::getDatabaseName(), false);
    if ($tables === []) {
        DB::statement('CREATE TABLE '.MARK.' (id INT)');

        return;
    }
    $used = in_array('users', $tables, true) && DB::table('users')->exists();
    if (! in_array(MARK, $tables, true)) {
        if ($used) {
            return;
        }
        throw new RuntimeException('The database holds only part of a Panel, so nothing was changed. Restore a snapshot, or import the whole Panel again. If the first deploy never worked, remove the project with its data and create it again.');
    }
    // Stopped after its last step: only the mark is left to remove, which the administrator's step does.
    if ($used && onlyOurs()) {
        return;
    }
    $foreign = in_array('eggs', $tables, true) && DB::table('eggs')->whereNotIn('author', SEEDED)->exists();
    foreach (array_diff($tables, FILLED) as $table) {
        $foreign = $foreign || DB::table($table)->exists();
    }
    if ($foreign) {
        throw new RuntimeException('The database holds a Panel beside a stopped install, so nothing was changed. '.($used
            ? 'To keep that Panel, remove the table '.MARK.' and deploy again.'
            : 'It has no user: restore a snapshot, or import the whole Panel again.'));
    }
    echo "The first install was stopped: it starts over.\n";
    // Not `db:wipe`: the Panel refuses it in production.
    Schema::dropAllTables();
    DB::statement('CREATE TABLE '.MARK.' (id INT)');
}

function administrator(CreatesUsers $users): void
{
    $made = ! User::query()->exists();
    if ($made) {
        $users->create([
            'email' => (string) getenv('PANEL_ADMIN_EMAIL'),
            'username' => (string) getenv('PANEL_ADMIN_USERNAME'),
            'name_first' => 'Panel',
            'name_last' => 'Administrator',
            // Never empty: the Panel would make up a password nobody knows.
            'password' => getenv('PANEL_ADMIN_PASSWORD') ?: throw new RuntimeException('PANEL_ADMIN_PASSWORD is missing.'),
            'root_admin' => true,
        ]);
        if (! User::query()->where('root_admin', true)->exists()) {
            throw new RuntimeException('The first administrator was not created.');
        }
    }
    Schema::dropIfExists(MARK);
    echo $made
        ? "The first administrator is created.\n"
        : "The Panel already has users: the first administrator is left as it is.\n";
}

try {
    require __DIR__.'/vendor/autoload.php';
    $app = require __DIR__.'/bootstrap/app.php';
    $app->make(Kernel::class)->bootstrap();
    match ($argv[1] ?? '') {
        'prepare' => prepare(),
        'administrator' => administrator($app->make(CreatesUsers::class)),
    };
} catch (ValidationException $exception) {
    fwrite(STDERR, "The first administrator can't be created:\n");
    foreach ($exception->validator->errors()->all() as $error) {
        fwrite(STDERR, "- {$error}\n");
    }
    exit(1);
} catch (Throwable $exception) {
    // A query's own message lists its values; the database's doesn't.
    $shown = $exception instanceof QueryException ? $exception->getPrevious() ?? $exception : $exception;
    fwrite(STDERR, "The release stopped: {$shown->getMessage()}\n");
    exit(1);
}
