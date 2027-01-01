<?php
// api/order_tools.php — ordine di oggetti e modelli (2026-12-25)
//
// Ordine naturale dei nomi: «Sala 2» prima di «Sala 10», maiuscole e accenti ignorati.
// Oggetti: Tipo A, Tipo B (naturale), poi obj_order dentro il gruppo (0 = nessun ordine:
// dopo gli ordinati), poi nome naturale, poi obj_id.
// Modelli di un oggetto: object_models_connections.sort_order, poi mod_id.
// Schema: install/upgrade/2026-12-25_ordine_oggetti_modelli.sql

/** Confronto naturale di due testi (Collator di intl se c'è, altrimenti strnatcasecmp). */
function ra_natcmp(string $a, string $b): int {
  static $coll = null;
  if ($coll === null) {
    $coll = false;
    if (class_exists('Collator')) {
      $c = new Collator('it_IT');
      $c->setAttribute(Collator::NUMERIC_COLLATION, Collator::ON);
      $c->setStrength(Collator::SECONDARY);   // ignora maiuscole/minuscole, non gli accenti
      $coll = $c;
    }
  }
  return $coll ? (int)$coll->compare($a, $b) : strnatcasecmp($a, $b);
}

/** Ordina righe di `objects` (servono obj_type_A, obj_type_B, obj_order, obj_name, obj_id). */
function ra_sort_objects(array &$rows): void {
  usort($rows, function ($x, $y) {
    // Tipi: a parità naturale («Sala» / «sala») spareggio esatto, così ogni gruppo resta
    // tutto di seguito (la finestra Oggetti sposta le righe solo dentro il gruppo)
    $ax = (string)($x['obj_type_A'] ?? ''); $ay = (string)($y['obj_type_A'] ?? '');
    $c = ra_natcmp($ax, $ay) ?: strcmp($ax, $ay);
    if ($c) return $c;
    $bx = (string)($x['obj_type_B'] ?? ''); $by = (string)($y['obj_type_B'] ?? '');
    $c = ra_natcmp($bx, $by) ?: strcmp($bx, $by);
    if ($c) return $c;
    $ox = (int)($x['obj_order'] ?? 0);
    $oy = (int)($y['obj_order'] ?? 0);
    if ($ox !== $oy) {
      if ($ox === 0) return 1;      // senza ordine: in fondo al gruppo
      if ($oy === 0) return -1;
      return $ox <=> $oy;
    }
    $c = ra_natcmp((string)($x['obj_name'] ?? ''), (string)($y['obj_name'] ?? ''));
    if ($c) return $c;
    return (int)($x['obj_id'] ?? 0) <=> (int)($y['obj_id'] ?? 0);
  });
}

/** Posto per un nuovo collegamento: in fondo ai modelli dell'oggetto. */
function ra_link_next_sort(PDO $pdo, int $objId): int {
  $st = $pdo->prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM object_models_connections WHERE obj_id = ?");
  $st->execute([$objId]);
  return (int)$st->fetchColumn();
}

/**
 * Nuovo ordine dei modelli di un oggetto. $order = mod_id nell'ordine voluto; può essere
 * una PARTE dei modelli collegati (la finestra mostra solo l'ambito scelto, o le righe
 * filtrate): quei modelli si scambiano fra loro i posti che occupano, gli altri restano
 * dove sono. Gli id non collegati si ignorano. Riscrive sort_order = 1..n.
 */
function ra_link_reorder(PDO $pdo, int $objId, array $order): void {
  $st = $pdo->prepare("SELECT mod_id FROM object_models_connections WHERE obj_id = ? ORDER BY sort_order, mod_id");
  $st->execute([$objId]);
  $full = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));

  $linked = array_flip($full);
  $sub = [];
  foreach ($order as $id) {
    $id = (int)$id;
    if (isset($linked[$id]) && !in_array($id, $sub, true)) $sub[] = $id;
  }
  if ($sub) {
    $inSub = array_flip($sub);
    $k = 0;
    foreach ($full as $i => $id) {
      if (isset($inSub[$id])) $full[$i] = $sub[$k++];
    }
  }

  $up = $pdo->prepare("UPDATE object_models_connections SET sort_order = ? WHERE obj_id = ? AND mod_id = ?");
  foreach ($full as $i => $id) $up->execute([$i + 1, $objId, $id]);
}
