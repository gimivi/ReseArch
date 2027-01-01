<?php
// =============================================================================
// api/pdf_reading_highlights.php — evidenziazioni delle letture (file SQLite) nell'App PDF, in sola lettura
// =============================================================================
// _doc/module-sqt-sqlite.md §5 (passo 5). Il modello PDF indica i file di lettura nel mod_spec:
//   "readings": [ {"mod_id": 908}, {"mod_id": 912, "source_key": "carandini"} ]
// Per ogni file si prende la tabella highlight delle fonti di questo PDF:
//   - source_key, se indicata;
//   - altrimenti le fonti con source.mod_id = il modello PDF;
//   - altrimenti le fonti con source.pdf_sha256 = l'impronta del file PDF (il PDF non era ancora sulla piattaforma
//     quando si è letta la fonte).
// Le righe hanno la forma di pdf_highlights (hl_*), con hl_readonly = 1, hl_origin = 'import', id negativi e un
// tipo per stato della proposta (hlt_id da -1 a -5, non in pdf_highlights_type): si filtrano come gli altri tipi.
// Le annotazioni manuali restano nelle tabelle della piattaforma (o della ricerca): qui non si scrive niente.
// Un file che non si apre non blocca il PDF: errore nel registro del server, le altre evidenziazioni si vedono.
// I file devono essere modelli dello stesso WP (come in api/sqlite_grid.php).
// =============================================================================
declare(strict_types=1);

require_once __DIR__ . '/sqlite_lib.php';
require_once __DIR__ . '/i18n.php';

/** Colori come i badge delle proposte (stato → hlt_id, colore con trasparenza). */
const HL_READING_TYPES = [
  'proposed' => [-1, '#0d6efd55'],
  'accepted' => [-2, '#19875455'],
  'doubtful' => [-3, '#fd7e1455'],
  'rejected' => [-4, '#dc354555'],
  ''         => [-5, '#6c757d55'],     // evidenziazione senza proposta
];

/** File di lettura indicati dal mod_spec del modello PDF: [['mod_id' => N, 'source_key' => ''|chiave], …]. */
function hl_reading_refs(PDO $pdo, int $pdfModId): array {
  $st = $pdo->prepare("SELECT mod_spec FROM models WHERE mod_id = ? LIMIT 1");
  $st->execute([$pdfModId]);
  $spec = json_decode((string)($st->fetchColumn() ?: ''), true);
  $out = [];
  foreach ((is_array($spec['readings'] ?? null) ? $spec['readings'] : []) as $r) {
    $id = (int)(is_array($r) ? ($r['mod_id'] ?? 0) : $r);
    if ($id > 0) $out[] = ['mod_id' => $id, 'source_key' => is_array($r) ? trim((string)($r['source_key'] ?? '')) : ''];
  }
  return array_slice($out, 0, 20);
}

/** Tipi aggiunti (uno per stato), se il modello PDF ha file di lettura. */
function hl_reading_types(PDO $pdo, int $pdfModId): array {
  if ($pdfModId <= 0 || !hl_reading_refs($pdo, $pdfModId)) return [];
  $out = [];
  $i = 0;
  foreach (HL_READING_TYPES as $status => [$id, $color]) {
    $out[] = ['hlt_id' => $id, 'hlt_title' => t('pdf_hl.reading.' . ($status ?: 'none')), 'hlt_color' => $color,
              'hlt_is_view' => 0, 'hlt_order' => 1000 + $i++, 'hlt_readonly' => 1];
  }
  return $out;
}

/** Evidenziazioni dei file di lettura per il modello PDF, nella forma di pdf_highlights. */
function hl_reading_rows(PDO $pdo, int $pdfModId, int $wpId): array {
  $refs = hl_reading_refs($pdo, $pdfModId);
  if (!$refs) return [];
  $sha = null;                                     // impronta del PDF, calcolata solo se serve
  $rows = [];
  foreach ($refs as $k => $ref) {
    try {
      $file = sqt_model_file($pdo, $ref['mod_id'], $wpId);
      if (!$file || !is_file($file['fs']) || !sqt_is_sqlite($file['fs'])) {
        error_log("[pdf_reading_highlights] modello {$ref['mod_id']} non è un file SQLite del WP $wpId");
        continue;
      }
      $db = sqt_open($file['fs']);
      $keys = [];
      if ($ref['source_key'] !== '') {
        $keys = [$ref['source_key']];
      } else {
        $st = $db->prepare('SELECT source_key FROM source WHERE mod_id = ?');
        $st->bindValue(1, $pdfModId, PDO::PARAM_INT);
        $st->execute();
        $keys = $st->fetchAll(PDO::FETCH_COLUMN);
        if (!$keys) {
          if ($sha === null) {
            $pdf = sqt_model_path($pdo, $pdfModId, $wpId);
            $sha = ($pdf && is_file($pdf['fs'])) ? (string)hash_file('sha256', $pdf['fs']) : '';
          }
          if ($sha !== '') {
            $st = $db->prepare('SELECT source_key FROM source WHERE lower(pdf_sha256) = ?');
            $st->execute([$sha]);
            $keys = $st->fetchAll(PDO::FETCH_COLUMN);
          }
        }
      }
      if (!$keys) continue;
      $ph = implode(',', array_fill(0, count($keys), '?'));
      $st = $db->prepare("SELECT h.*, p.status AS p_status, p.subject_name, p.relation, p.object_name
                          FROM highlight h LEFT JOIN proposal p ON p.id = h.proposal_id
                          WHERE h.source_key IN ($ph) ORDER BY h.page, h.id");
      $st->execute(array_values($keys));
      foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $h) {
        $status = (string)($h['p_status'] ?? '');
        [$typeId, $color] = HL_READING_TYPES[$status] ?? HL_READING_TYPES[''];
        $label = trim((string)($h['label'] ?? ''));
        if ($label === '') {
          $label = implode(' · ', array_filter([(string)$h['subject_name'], (string)$h['relation'], (string)$h['object_name']], 'strlen'));
        }
        $rows[] = [
          'hl_id' => -(($k + 1) * 10000000 + (int)$h['id']),
          'mod_id' => $pdfModId, 'hlt_id' => $typeId,
          'hl_text' => $h['text'], 'hl_label' => $label !== '' ? mb_substr($label, 0, 255) : null,
          'hl_note' => $h['note'], 'hl_tags' => $h['tags'],
          'hl_page' => (int)$h['page'], 'hl_scale' => 1.0, 'hl_rotation' => 0, 'hl_spread' => 0,
          'hl_scroll_top' => 0.0, 'hl_scroll_left' => 0.0,
          'hl_rects' => $h['rects'] !== null ? json_decode((string)$h['rects'], true) : null,
          'hl_marker_x' => $h['marker_x'] !== null ? (float)$h['marker_x'] : null,
          'hl_marker_y' => $h['marker_y'] !== null ? (float)$h['marker_y'] : null,
          'hl_created_at' => $h['created_at'], 'hl_user_id' => null, 'hl_origin' => 'import',
          'hl_ref' => $h['proposal_id'] !== null
                      ? t('pdf_hl.reading.ref', ['file' => $file['mod_name'] ?: $file['name'], 'id' => (int)$h['proposal_id']])
                      : ($file['mod_name'] ?: $file['name']),
          'hlt_title' => t('pdf_hl.reading.' . ($status ?: 'none')), 'hlt_color' => $color, 'hlt_is_view' => 0,
          'hl_author' => $file['mod_name'] ?: $file['name'],
          'hl_readonly' => 1,
        ];
      }
    } catch (Throwable $e) {
      error_log("[pdf_reading_highlights] modello {$ref['mod_id']}: " . $e->getMessage());
    }
  }
  return $rows;
}
