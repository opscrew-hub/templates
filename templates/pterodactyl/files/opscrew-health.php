<?php

/**
 * OpsCrew's health route: 200 while the Panel boots and its database and Redis both answer, else
 * 503. It reads nothing from the request and says only `ok` or `unavailable`. The Panel has no such
 * route: its login page answers without asking the database.
 */

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Redis;

header('Content-Type: text/plain; charset=utf-8');
header('Cache-Control: no-store');

try {
    require dirname(__DIR__).'/vendor/autoload.php';
    $app = require dirname(__DIR__).'/bootstrap/app.php';
    $app->make(Kernel::class)->bootstrap();
    DB::select('select 1');
    Redis::connection()->ping();
    echo 'ok';
} catch (Throwable) {
    http_response_code(503);
    echo 'unavailable';
}
