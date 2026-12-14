<?php
// Endpoint OAuth «register» con indirizzo pulito (alcuni client aggiungono i parametri con «?»): vedi api/oauth.php
declare(strict_types=1);
define('OAUTH_ACTION', 'register');
require __DIR__ . '/oauth.php';
