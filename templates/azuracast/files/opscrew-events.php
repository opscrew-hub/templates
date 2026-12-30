<?php

/**
 * OpsCrew's plugin for AzuraCast: it only adds the command `opscrew:first-administrator`
 * (opscrew-first-administrator.php). AzuraCast loads this file as `plugins/opscrew/events.php`.
 */

declare(strict_types=1);

use App\CallableEventDispatcherInterface;
use App\Event\BuildConsoleCommands;

return static function (CallableEventDispatcherInterface $dispatcher): void {
    $dispatcher->addListener(
        BuildConsoleCommands::class,
        static function (BuildConsoleCommands $event): void {
            // AzuraCast's autoloader knows only its own classes.
            require_once __DIR__ . '/opscrew-first-administrator.php';
            $event->addAliases(['opscrew:first-administrator' => Plugin\Opscrew\FirstAdministrator::class]);
        }
    );
};
