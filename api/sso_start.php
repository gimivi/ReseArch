<?php
// api/sso_start.php?provider=orcid|google|github[&mode=link|register|reauth]
// Avvia l'accesso con un account esterno: manda il browser al fornitore (_doc/arch-sso-ospiti.md §3.1).
// mode=link:     collega l'account esterno al membro già entrato con la password (da account.php).
// mode=register: l'ospite (o chi non è entrato) crea un account con l'account esterno, senza password
//                (sso_register.php, §3.5). Un giro nuovo dal fornitore: l'utente nasce solo da una
//                prova d'identità appena fatta, non dalla sessione da ospite.
// mode=reauth:   il membro conferma la propria identità con un account esterno collegato, al posto
//                della password attuale (cambio email o nuova password in account.php, §3.6).
declare(strict_types=1);
session_start();

require_once __DIR__ . '/sso_lib.php';

$provider = (string)($_GET['provider'] ?? '');
$mode     = (string)($_GET['mode'] ?? '');
if (!in_array($mode, ['link', 'register', 'reauth'], true)) $mode = 'login';

if (!isset(ra_sso_enabled()[$provider])) {
    header('Location: ../index.php?sso_error=provider');
    exit;
}
if ($mode === 'register') {
    $u = $_SESSION['user'] ?? null;
    if (is_array($u) && !empty($u['id'])) {   // già membro
        header('Location: ../researches.php');
        exit;
    }
}
if ($mode === 'link' || $mode === 'reauth') {
    $u = $_SESSION['user'] ?? null;
    if (!is_array($u) || empty($u['id']) || !empty($u['guest'])) {
        header('Location: ../index.php');
        exit;
    }
    // durante "Accedi come" si collegherebbe il proprio account esterno all'utente impersonato
    if (isset($_SESSION['impersonator'])) {
        header('Location: ../account.php?sso_error=impersonating');
        exit;
    }
}

header('Cache-Control: no-store');
header('Location: ' . ra_sso_begin($provider, $mode));
exit;
