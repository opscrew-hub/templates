<?php

/**
 * Creates the Panel's first administrator, from PANEL_ADMIN_EMAIL, PANEL_ADMIN_USERNAME and
 * PANEL_ADMIN_PASSWORD, while the Panel has no user at all. Later runs change nothing, so a password
 * changed in the Panel stays changed. It uses the action behind the Panel's own `p:user:make`,
 * without the password on a command line.
 */

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Validation\ValidationException;
use Pterodactyl\Contracts\Users\CreatesUsers;
use Pterodactyl\Models\User;

require __DIR__.'/vendor/autoload.php';
$app = require __DIR__.'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

if (User::query()->exists()) {
    echo "The Panel already has users: the first administrator is left as it is.\n";
    exit(0);
}

try {
    $app->make(CreatesUsers::class)->create([
        'email' => (string) getenv('PANEL_ADMIN_EMAIL'),
        'username' => (string) getenv('PANEL_ADMIN_USERNAME'),
        'name_first' => 'Panel',
        'name_last' => 'Administrator',
        // Never empty: the Panel would make up a password nobody knows.
        'password' => getenv('PANEL_ADMIN_PASSWORD') ?: throw new RuntimeException('PANEL_ADMIN_PASSWORD is missing.'),
        'root_admin' => true,
    ]);
} catch (ValidationException $exception) {
    fwrite(STDERR, "The first administrator can't be created:\n");
    foreach ($exception->validator->errors()->all() as $error) {
        fwrite(STDERR, "- {$error}\n");
    }
    exit(1);
}

echo "The first administrator is created.\n";
