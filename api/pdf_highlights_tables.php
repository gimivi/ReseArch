<?php
// api/pdf_highlights_tables.php
// Quali tabelle di annotazione usa un modello PDF (2026-12-01).
//
// ra_pdf_hl_tables($pdo, $mod_id) → ['hl' => '`db`.`tabella`', 'types' => '`db`.`tabella`', 'key' => 'scaenae' | '']
// La chiave "highlights" del mod_spec del modello sceglie una voce di cfg/pdf_highlights_schema.php;
// senza chiave, o con una chiave sconosciuta, le tabelle di base pdf_highlights / pdf_highlights_type.
// I nomi arrivano solo dalla configurazione del server e sono controllati prima di entrare nell'SQL.

declare(strict_types=1);

function ra_pdf_hl_base_tables(): array {
    return ['hl' => '`pdf_highlights`', 'types' => '`pdf_highlights_type`', 'key' => ''];
}

function ra_pdf_hl_tables(PDO $pdo, int $mod_id): array {
    if ($mod_id <= 0) return ra_pdf_hl_base_tables();
    $st = $pdo->prepare("SELECT mod_spec FROM models WHERE mod_id = ? LIMIT 1");
    $st->execute([$mod_id]);
    $spec = json_decode((string)($st->fetchColumn() ?: ''), true);
    $key  = is_array($spec) ? trim((string)($spec['highlights'] ?? '')) : '';
    if ($key === '') return ra_pdf_hl_base_tables();

    static $cfg = null;
    if ($cfg === null) {
        $f   = __DIR__ . '/../cfg/pdf_highlights_schema.php';
        $cfg = is_file($f) ? (require $f) : [];
        if (!is_array($cfg)) $cfg = [];
    }
    $c = $cfg[$key] ?? null;
    if (!is_array($c)) {
        error_log("[pdf_highlights] chiave '$key' del modello $mod_id assente da cfg/pdf_highlights_schema.php: uso le tabelle di base");
        return ra_pdf_hl_base_tables();
    }
    $ok = static fn($s) => is_string($s) && preg_match('/^[A-Za-z0-9_]{1,64}$/', $s);
    if (!$ok($c['table'] ?? null) || !$ok($c['types'] ?? null)) {
        throw new RuntimeException("Configurazione delle annotazioni '$key' non valida.");
    }
    // "db" = nome logico del registro di cfg_MYSQL.php (api/db_registry.php); vuoto = database della piattaforma
    $db = '';
    if ((string)($c['db'] ?? '') !== '') {
        require_once __DIR__ . '/db_registry.php';
        $db = ra_db_physical((string)$c['db']);
    }
    $q = static fn($t) => ($db !== '' ? "`$db`." : '') . "`$t`";
    return ['hl' => $q($c['table']), 'types' => $q($c['types']), 'key' => $key];
}
