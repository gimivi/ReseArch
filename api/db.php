<?php

$db = require __DIR__ . '/../cfg/cfg_MYSQL.php'; // adatta il percorso

try {
    $dsn = sprintf(
        "mysql:host=%s;port=%d;dbname=%s;charset=%s",
        $db['host'],
        (int)$db['port'],
        $db['db_main'],
        $db['charset']
    );

    $pdo = new PDO($dsn, $db['user'], $db['pass'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);

} catch (PDOException $e) {
    http_response_code(500);
    echo json_encode([
        'success' => false,
        'message' => 'Errore di connessione al database.'
    ]);
    exit;
}

// Utente sospeso dall'amministratore: la sua sessione si chiude alla prima richiesta che passa di qui
// (quasi tutte le pagine e le API). api/user_status.php, _doc/arch-permessi.md §11.10
if (session_status() === PHP_SESSION_ACTIVE && !empty($_SESSION['user']['id'])) {
    require_once __DIR__ . '/user_status.php';
    ra_user_lock_guard($pdo);
}
