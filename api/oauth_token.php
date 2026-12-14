<?php
// Endpoint OAuth «token» con indirizzo pulito (alcuni client aggiungono i parametri con «?»): vedi api/oauth.php
declare(strict_types=1);
define('OAUTH_ACTION', 'token');
require __DIR__ . '/oauth.php';
