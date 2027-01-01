<?php
// =============================================================================
// api/ai_offers_lib.php — disponibilità di procedure e flussi ComfyUI sulle macchine (§20.3)
// =============================================================================
// Il proprietario di una macchina offre una procedura (kind 'proc') o un flusso (kind 'comfy') a sé,
// a un gruppo di lavoro, a una ricerca o a tutta la piattaforma (tabella ai_machine_offers,
// install/upgrade/2026-12-30_ai_offerte.sql). Qui: appartenenze dell'utente e macchine ammesse.
// Vale solo una disponibilità accesa (active = 1) con la riga non sospesa (suspended = 0), 2026-12-30.
//
// Appartenenza (2026-12-30):
//   ricerca = un ruolo nella ricerca (users_res_permissions) o in un suo WP (users_wp_permissions);
//   WP      = un ruolo nel WP, oppure PI (P) della sua ricerca.
// Solo funzioni. Richiede db.php ($pdo).
// =============================================================================
declare(strict_types=1);

const AI_OFFER_KINDS  = ['proc', 'comfy'];
const AI_OFFER_SCOPES = ['owner', 'wp', 'research', 'platform'];

/** Ricerche e WP di cui l'utente fa parte: ['research' => [id…], 'wp' => [id…]]. */
function ai_offer_memberships(PDO $pdo, int $uid): array {
  static $cache = [];
  if (isset($cache[$uid])) return $cache[$uid];
  $st = $pdo->prepare("SELECT res_id FROM users_res_permissions WHERE user_id = ?
                       UNION SELECT w.res_id FROM users_wp_permissions p JOIN workpackages w ON w.wp_id = p.wp_id WHERE p.user_id = ?");
  $st->execute([$uid, $uid]);
  $res = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
  $st = $pdo->prepare("SELECT wp_id FROM users_wp_permissions WHERE user_id = ?
                       UNION SELECT w.wp_id FROM workpackages w JOIN users_res_permissions r ON r.res_id = w.res_id
                       WHERE r.user_id = ? AND r.perm = 'P'");
  $st->execute([$uid, $uid]);
  $wp = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
  return $cache[$uid] = ['research' => array_values(array_unique($res)), 'wp' => array_values(array_unique($wp))];
}

/**
 * (2026-12-31) Condizione SQL per la scelta di un lavoro in coda (api/ai_jobs.php, claim): per procedure e flussi
 * ComfyUI la macchina che chiede (un segnaposto ?, il suo nome) deve offrire ADESSO quella procedura o quel flusso
 * all'utente del lavoro, con le stesse regole di ai_offer_memberships / ai_offer_workers. Così spegnere un'offerta
 * toglie la macchina anche dai lavori già in coda (il lavoro che sta facendo lo finisce) e accenderla la aggiunge.
 * Riferisce le colonne di ai_jobs per nome di tabella: la query esterna deve essere FROM ai_jobs senza alias.
 * Il nome viene da model ('proc:<id>' / 'comfy:<flusso>').
 */
const AI_LIVE_OFFER_SQL = "(ai_jobs.kind NOT IN ('proc','comfy') OR EXISTS (
    SELECT 1 FROM ai_machine_offers o LEFT JOIN ai_machines mc ON mc.worker = o.worker
    WHERE o.worker = ? AND o.kind = ai_jobs.kind
      AND o.name = SUBSTRING(ai_jobs.model, LOCATE(':', ai_jobs.model) + 1)
      AND o.active = 1 AND o.suspended = 0 AND (
           o.scope = 'platform'
        OR (o.scope = 'owner' AND mc.owner_user_id = ai_jobs.user_id)
        OR (o.scope = 'wp' AND (
              o.scope_id IN (SELECT up.wp_id FROM users_wp_permissions up WHERE up.user_id = ai_jobs.user_id)
           OR o.scope_id IN (SELECT w.wp_id FROM workpackages w JOIN users_res_permissions r ON r.res_id = w.res_id
                             WHERE r.user_id = ai_jobs.user_id AND r.perm = 'P')))
        OR (o.scope = 'research' AND (
              o.scope_id IN (SELECT ur.res_id FROM users_res_permissions ur WHERE ur.user_id = ai_jobs.user_id)
           OR o.scope_id IN (SELECT w2.res_id FROM users_wp_permissions p2 JOIN workpackages w2 ON w2.wp_id = p2.wp_id
                             WHERE p2.user_id = ai_jobs.user_id))))))";

/** Gruppi che l'utente può scegliere per un'offerta: [['scope','id','label']…] (WP e ricerche di cui fa parte). */
function ai_offer_scope_choices(PDO $pdo, int $uid): array {
  $m = ai_offer_memberships($pdo, $uid);
  $out = [];
  if ($m['research']) {
    $st = $pdo->query("SELECT res_id, res_title FROM researches WHERE res_id IN (" . implode(',', $m['research']) . ") ORDER BY res_title");
    foreach ($st as $r) $out[] = ['scope' => 'research', 'id' => (int)$r['res_id'], 'label' => (string)$r['res_title']];
  }
  if ($m['wp']) {
    $st = $pdo->query("SELECT w.wp_id, w.wp_title, r.res_title FROM workpackages w LEFT JOIN researches r ON r.res_id = w.res_id
                       WHERE w.wp_id IN (" . implode(',', $m['wp']) . ") ORDER BY r.res_title, w.wp_title");
    foreach ($st as $r) $out[] = ['scope' => 'wp', 'id' => (int)$r['wp_id'],
                                  'label' => (string)$r['wp_title'] . ($r['res_title'] ? ' — ' . $r['res_title'] : '')];
  }
  return $out;
}

/** Macchine su cui l'utente può usare la procedura o il flusso (da ai_machine_offers), in linea o no. */
function ai_offer_workers(PDO $pdo, int $uid, string $kind, string $name): array {
  $m = ai_offer_memberships($pdo, $uid);
  $wp  = $m['wp'] ?: [0];
  $res = $m['research'] ?: [0];
  $st = $pdo->prepare("SELECT DISTINCT o.worker FROM ai_machine_offers o LEFT JOIN ai_machines mc ON mc.worker = o.worker
                       WHERE o.kind = ? AND o.name = ? AND o.active = 1 AND o.suspended = 0 AND (
                             o.scope = 'platform'
                          OR (o.scope = 'owner' AND mc.owner_user_id = ?)
                          OR (o.scope = 'wp' AND o.scope_id IN (" . implode(',', array_map('intval', $wp)) . "))
                          OR (o.scope = 'research' AND o.scope_id IN (" . implode(',', array_map('intval', $res)) . ")))
                       ORDER BY o.worker");
  $st->execute([$kind, $name, $uid]);
  return $st->fetchAll(PDO::FETCH_COLUMN);
}

/** Tutte le offerte usabili dall'utente: ["kind|name" => [worker…]]. */
function ai_offer_available(PDO $pdo, int $uid): array {
  $m = ai_offer_memberships($pdo, $uid);
  $wp  = $m['wp'] ?: [0];
  $res = $m['research'] ?: [0];
  $st = $pdo->prepare("SELECT DISTINCT o.kind, o.name, o.worker FROM ai_machine_offers o LEFT JOIN ai_machines mc ON mc.worker = o.worker
                       WHERE o.active = 1 AND o.suspended = 0 AND (
                             o.scope = 'platform'
                          OR (o.scope = 'owner' AND mc.owner_user_id = ?)
                          OR (o.scope = 'wp' AND o.scope_id IN (" . implode(',', array_map('intval', $wp)) . "))
                          OR (o.scope = 'research' AND o.scope_id IN (" . implode(',', array_map('intval', $res)) . ")))
                       ORDER BY o.worker");
  $st->execute([$uid]);
  $out = [];
  foreach ($st as $r) $out[$r['kind'] . '|' . $r['name']][] = $r['worker'];
  return $out;
}
