<?php
// Reads the core's variable names and the SMTP variables; no value is written here.
define('DB_PASSWORD', getenv('DB_PASSWORD'));

return [
    'database' => [
        'host' => getenv('DB_HOST'),
        'password' => getenv('DB_PASSWORD'),
    ],
    'mail' => [
        'host' => getenv('SMTP_HOST'),
        'password' => getenv('SMTP_PASSWORD'),
    ],
];
