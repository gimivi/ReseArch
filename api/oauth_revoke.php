<?php
// Endpoint OAuth «revoke» con indirizzo pulito (alcuni client aggiungono i parametri con «?»): vedi api/oauth.php
declare(strict_types=1);
define('OAUTH_ACTION', 'revoke');
require __DIR__ . '/oauth.php';
