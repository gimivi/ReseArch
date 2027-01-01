<?php
// =============================================================================
// api/ai_tools_lib.php — catalogo dei pacchetti (tools/catalog.json) e loro zip
// =============================================================================
// Usato da api/ai_tools.php (menu «AI tools», gestore ReseArch Tools) e da api/ai_machines.php
// (aggiornamento dei pacchetti da remoto, 2026-12-30). Solo funzioni. Richiede ai_common.php e i18n.php.
// =============================================================================
declare(strict_types=1);

const AI_TOOLS_ROOTS = ['tools/packages/', 'integrations/'];

/** Catalogo letto da tools/catalog.json. */
function ai_tools_catalog(): array {
  $f = __DIR__ . '/../tools/catalog.json';
  $c = is_file($f) ? json_decode((string)file_get_contents($f), true) : null;
  return is_array($c['packages'] ?? null) ? $c['packages'] : [];
}

/** File del pacchetto: [nome nello zip => percorso assoluto]. Solo dentro AI_TOOLS_ROOTS. */
function ai_tools_files(array $pkg, string $root): array {
  $out = [];
  foreach ((array)($pkg['files'] ?? []) as $name => $rel) {
    $rel = str_replace('\\', '/', (string)$rel);
    $name = str_replace('\\', '/', (string)$name);
    if (str_contains($rel, '..') || str_contains($name, '..')) continue;
    $ok = false;
    foreach (AI_TOOLS_ROOTS as $r) if (str_starts_with($rel, $r)) $ok = true;
    if (!$ok) continue;
    $abs = $root . '/' . $rel;
    if (str_ends_with($rel, '/')) {
      if (!is_dir($abs)) continue;
      $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($abs, FilesystemIterator::SKIP_DOTS));
      foreach ($it as $f) {
        if (!$f->isFile()) continue;
        // niente cache di Python né flussi pubblicati della macchina di sviluppo
        if (preg_match('~[\\\\/](__pycache__|published)[\\\\/]|\.pyc$~', $f->getPathname())) continue;
        $sub = str_replace('\\', '/', substr($f->getPathname(), strlen($abs)));
        $out[rtrim($name, '/') . '/' . ltrim($sub, '/')] = $f->getPathname();
      }
    } elseif (is_file($abs)) {
      $out[$name] = $abs;
    }
  }
  ksort($out);
  return $out;
}

/** Zip del pacchetto (costruito se manca): [percorso, sha256, dimensione]. */
function ai_tools_zip(array $pkg, string $root): array {
  if (!class_exists('ZipArchive')) ai_json_err(t('ai_tools.err.zip'), 500);
  $files = ai_tools_files($pkg, $root);
  if (!$files) ai_json_err(t('ai_tools.err.not_found'), 404);
  $key = (string)$pkg['id'] . '|' . (string)($pkg['version'] ?? '');
  foreach ($files as $n => $p) $key .= "|$n:" . filemtime($p) . ':' . filesize($p);
  $dir = sys_get_temp_dir() . '/research_ai_tools';
  if (!is_dir($dir)) @mkdir($dir, 0700, true);
  $zip = $dir . '/' . preg_replace('/[^A-Za-z0-9_-]/', '', (string)$pkg['id']) . '-' . sha1($key) . '.zip';
  if (!is_file($zip)) {
    $tmp = $zip . '.' . bin2hex(random_bytes(4)) . '.tmp';
    $z = new ZipArchive();
    if ($z->open($tmp, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) ai_json_err(t('ai_tools.err.zip'), 500);
    $top = preg_replace('/[^A-Za-z0-9_-]/', '', (string)$pkg['id']) . '/';
    foreach ($files as $n => $p) $z->addFile($p, $top . $n);
    $z->close();
    @rename($tmp, $zip);
  }
  return [$zip, hash_file('sha256', $zip), filesize($zip)];
}

/** procedure.json di una procedura del catalogo (ingressi, uscite, modelli, interfaccia), o null (§20.1). */
function ai_procedure_manifest(array $p, string $root): ?array {
  $f = ai_tools_files($p, $root)['procedure.json'] ?? null;
  $m = $f ? json_decode((string)file_get_contents($f), true) : null;
  return is_array($m) ? $m : null;
}

/**
 * (2026-12-31) Ingresso «model» di una procedura: un modello della piattaforma (mod_id) con il file dell'estensione
 * giusta, che l'utente vede (o modifica, con "edit": true). Ritorna [mod_id, wp_id] o esce con l'errore.
 * Visibilità come ra_can_see_item con i permessi dell'utente sulla ricerca e sul WP del modello.
 */
function ai_proc_model_check(PDO $pdo, int $uid, array $inp, $v): array {
  require_once __DIR__ . '/visibility.php';
  require_once __DIR__ . '/edit_rights.php';
  $k = (string)$inp['key'];
  $modId = is_numeric($v) ? (int)$v : 0;
  $st = $pdo->prepare("SELECT m.mod_id, m.wp_id, w.res_id, m.mod_filename, m.mod_show FROM models m
                       JOIN workpackages w ON w.wp_id = m.wp_id WHERE m.mod_id = ?");
  $st->execute([$modId]);
  $m = $st->fetch(PDO::FETCH_ASSOC);
  if (!$m) ai_json_err(t('ai.err.proc_model_input', ['key' => $k]), 404);
  $ext = strtolower(pathinfo((string)$m['mod_filename'], PATHINFO_EXTENSION));
  $okExt = array_map(fn($e) => strtolower((string)$e), (array)($inp['ext'] ?? []));
  if ($okExt && !in_array($ext, $okExt, true)) ai_json_err(t('ai.err.proc_ext', ['key' => $k, 'ext' => implode(', ', $okExt)]));
  $us = $pdo->prepare("SELECT * FROM users WHERE id = ?");
  $us->execute([$uid]);
  $user = $us->fetch(PDO::FETCH_ASSOC) ?: null;
  $wpId = (int)$m['wp_id']; $resId = (int)$m['res_id'];
  $scope = ra_edit_scope($pdo, $user);
  $canEdit = ra_scope_can_edit($scope, 'model', $modId, $wpId, $resId);
  if (!empty($inp['edit'])) {
    if (!$canEdit) ai_json_err(t('ai.err.proc_model_edit', ['key' => $k]), 403);
  } elseif (!$canEdit) {
    $rp = $pdo->prepare("SELECT perm FROM users_res_permissions WHERE user_id = ? AND res_id = ? LIMIT 1");
    $rp->execute([$uid, $resId]);
    $wq = $pdo->prepare("SELECT perm FROM users_wp_permissions WHERE user_id = ? AND wp_id = ? LIMIT 1");
    $wq->execute([$uid, $wpId]);
    $wpPerm = $wq->fetchColumn() ?: null;
    if (!ra_can_see_item($user, (int)$m['mod_show'], $rp->fetchColumn() ?: null, $wpPerm === 'V' ? null : $wpPerm, false)) {
      ai_json_err(t('ai.err.proc_model_input', ['key' => $k]), 404);
    }
  }
  return [$modId, $wpId];
}

/**
 * Valori e file mandati a una procedura, controllati con gli ingressi del suo procedure.json (§20.1).
 * Tipi: file (ext, max_mb), number (min, max), bool, choice (options), ollama_model, text (max_len),
 *       model (2026-12-31: modello della piattaforma, ext, role, edit — ai_proc_model_check).
 * Un valore mancante prende il default; un ingresso required senza valore è un errore.
 * Un bool con "role": "only_mine" non va al programma: restringe le macchine a quelle dell'utente.
 * Ritorna [valori, file [{key, file_id, name}], id dei file, modelli di Ollama scelti [], modelli della piattaforma
 * [{key, mod_id, wp_id, role}], solo le macchine dell'utente (bool)].
 */
function ai_proc_check_inputs(PDO $pdo, int $uid, array $mf, array $values, array $fileIn): array {
  $clean = []; $files = []; $ids = []; $ollama = []; $models = []; $onlyMine = false;
  $fq = $pdo->prepare("SELECT file_id, name, size FROM ai_files
                       WHERE file_id = ? AND user_id = ? AND role = 'input' AND complete = 1 AND job_id IS NULL");
  foreach ((array)($mf['inputs'] ?? []) as $inp) {
    if (!is_array($inp) || !preg_match('/^[A-Za-z0-9_]{1,40}$/', (string)($inp['key'] ?? ''))) continue;
    $k = (string)$inp['key']; $kind = (string)($inp['kind'] ?? 'text'); $req = !empty($inp['required']);
    if ($kind === 'file') {
      if (!isset($fileIn[$k])) { if ($req) ai_json_err(t('ai.err.proc_input', ['key' => $k])); continue; }
      $fq->execute([(int)$fileIn[$k], $uid]);
      $f = $fq->fetch(PDO::FETCH_ASSOC);
      if (!$f) ai_json_err(t('ai.err.input_file', ['key' => $k]));
      $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
      $okExt = array_map(fn($e) => strtolower((string)$e), (array)($inp['ext'] ?? []));
      if ($okExt && !in_array($ext, $okExt, true)) ai_json_err(t('ai.err.proc_ext', ['key' => $k, 'ext' => implode(', ', $okExt)]));
      if (!empty($inp['max_mb']) && (int)$f['size'] > (float)$inp['max_mb'] * 1048576) ai_json_err(t('ai.err.too_big'), 413);
      $files[] = ['key' => $k, 'file_id' => (int)$f['file_id'], 'name' => (string)$f['name']];
      $ids[] = (int)$f['file_id'];
      continue;
    }
    $v = $values[$k] ?? null;
    if ($v === null || $v === '') $v = $inp['default'] ?? null;
    if ($v === null) { if ($req) ai_json_err(t('ai.err.proc_input', ['key' => $k])); continue; }
    if ($kind === 'model') {
      [$mid, $mwp] = ai_proc_model_check($pdo, $uid, $inp, $v);
      $models[] = ['key' => $k, 'mod_id' => $mid, 'wp_id' => $mwp, 'role' => (string)($inp['role'] ?? '')];
      $clean[$k] = $mid;
      continue;
    }
    if ($kind === 'bool' && ($inp['role'] ?? '') === 'only_mine') {
      $onlyMine = filter_var($v, FILTER_VALIDATE_BOOLEAN);
      continue;
    }
    switch ($kind) {
      case 'number':
        if (!is_numeric($v)) ai_json_err(t('ai.err.not_number', ['key' => $k]));
        $v = $v + 0;
        if ((isset($inp['min']) && $v < $inp['min']) || (isset($inp['max']) && $v > $inp['max'])) {
          ai_json_err(t('ai.err.proc_range', ['key' => $k, 'min' => $inp['min'] ?? '—', 'max' => $inp['max'] ?? '—']));
        }
        break;
      case 'bool':
        $v = filter_var($v, FILTER_VALIDATE_BOOLEAN);
        break;
      case 'choice':
        if (!in_array((string)$v, array_map('strval', (array)($inp['options'] ?? [])), true)) ai_json_err(t('ai.err.proc_choice', ['key' => $k]));
        $v = (string)$v;
        break;
      case 'ollama_model':
        $v = trim((string)$v);
        if (!preg_match('~^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$~', $v)) ai_json_err(t('ai_machines.err.model'));
        $ollama[] = $v;
        break;
      default:
        if (!is_scalar($v)) ai_json_err(t('ai.err.proc_input', ['key' => $k]));
        $v = mb_substr((string)$v, 0, max(1, min(20000, (int)($inp['max_len'] ?? 2000))));
    }
    $clean[$k] = $v;
  }
  return [$clean, $files, $ids, array_values(array_unique($ollama)), $models, $onlyMine];
}

/**
 * (2027-01-01) Lavoro di procedura fallito sulla macchina $worker: va rimesso in coda per un'altra macchina?
 * Sì se ha fallito meno di proc_retry_other volte (cfg, di serie 1) e almeno un'altra macchina lo può prendere
 * (offerta attuale all'utente del lavoro, entro workers_ok se c'è, esclusi i fallimenti precedenti), in linea o no.
 * Ritorna ['params' => JSON con failed_on aggiornato, 'message' => testo] oppure null (resta in errore).
 */
function ai_proc_retry_other(PDO $pdo, array $cfg, int $jobId, string $worker, string $msg): ?array {
  require_once __DIR__ . '/ai_offers_lib.php';
  $max = max(0, (int)($cfg['proc_retry_other'] ?? 1));
  if ($max === 0 || $worker === '') return null;
  $st = $pdo->prepare("SELECT user_id, model, params, workers_ok FROM ai_jobs WHERE job_id = ?");
  $st->execute([$jobId]);
  $j = $st->fetch(PDO::FETCH_ASSOC);
  if (!$j) return null;
  $params = json_decode((string)$j['params'], true);
  if (!is_array($params) || $params === []) return null;               // contenuto già cancellato
  $failed = array_values(array_unique(array_map('strval', (array)($params['failed_on'] ?? []))));
  if (count($failed) >= $max) return null;
  $failed[] = $worker;
  $pid = substr((string)$j['model'], strlen('proc:'));
  $others = ai_offer_workers($pdo, (int)$j['user_id'], 'proc', $pid);
  if ($j['workers_ok'] !== null && $j['workers_ok'] !== '') $others = array_intersect($others, explode(',', (string)$j['workers_ok']));
  $others = array_values(array_diff($others, $failed));
  if (!$others) return null;
  $params['failed_on'] = $failed;
  return ['params' => json_encode($params, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
          'message' => t('ai.msg.retry_other', ['worker' => $worker, 'msg' => mb_substr($msg, 0, 300)])];
}

/** Pacchetti del catalogo per id. */
function ai_tools_by_id(): array {
  $byId = [];
  foreach (ai_tools_catalog() as $p) if (is_array($p) && !empty($p['id'])) $byId[(string)$p['id']] = $p;
  return $byId;
}


/**
 * (2026-12-31) Modelli della piattaforma dati a una procedura (_doc/arch-lettore-procedura.md §4):
 *   role reading  → profilo.json estratto dal file SQLite di lettura (file d'ingresso «profilo»)
 *   role glossary → glossario.json dalla vista v_glossario (file d'ingresso «glossario»)
 *   role source   → il file del modello lo scarica il worker (action input_model); nei valori, al posto del mod_id,
 *                   la descrizione della fonte {source_key, title, author, year, kind, method, double_page, mod_id}
 *                   presa dal modello (mod_name, mod_spec.reading)
 * Ritorna [file [{key, file_id, name}], id dei file, da scaricare [{key, mod_id, wp_id, name, size}], valori].
 */
function ai_proc_models_prepare(PDO $pdo, array $cfg, int $uid, array $models, array $values): array {
  require_once __DIR__ . '/sqlite_lib.php';
  require_once __DIR__ . '/reading_merge.php';
  $files = []; $ids = []; $dl = [];
  $ttl = 7 * 86400;
  $json = function (string $key, string $name, array $data) use ($pdo, $cfg, $uid, $ttl, &$files, &$ids): void {
    [$fid, , $path] = ai_file_new($pdo, $cfg, $uid, null, 'input', '', 'file', $name, $ttl);
    $bytes = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($bytes === false || file_put_contents($path, $bytes) === false) ai_json_err(t('ai.err.files_dir'), 500);
    $pdo->prepare("UPDATE ai_files SET size = ?, complete = 1 WHERE file_id = ?")->execute([strlen($bytes), $fid]);
    $files[] = ['key' => $key, 'file_id' => $fid, 'name' => $name];
    $ids[] = $fid;
  };
  foreach ($models as $m) {
    $role = $m['role'];
    try {
      if ($role === 'reading' || $role === 'glossary') {
        $f = sqt_model_file($pdo, $m['mod_id'], $m['wp_id']);
        if (!$f || !is_file($f['fs']) || !sqt_is_sqlite($f['fs'])) throw new InvalidArgumentException("«{$m['key']}»: file SQLite non trovato");
        $db = sqt_open($f['fs']);
        if ($role === 'reading') {
          sqt_upgrade($db);
          $json('profilo', 'profilo.json', rl_profile_export($db));
        } else {
          $json('glossario', 'glossario.json', rl_glossary_export($db));
        }
        $db = null;
      } elseif ($role === 'source') {
        $f = sqt_model_path($pdo, $m['mod_id'], $m['wp_id']);
        if (!$f || !is_file($f['fs'])) throw new InvalidArgumentException("«{$m['key']}»: file del modello non trovato");
        $st = $pdo->prepare("SELECT mod_name, mod_spec FROM models WHERE mod_id = ?");
        $st->execute([$m['mod_id']]);
        $row = $st->fetch(PDO::FETCH_ASSOC) ?: [];
        $spec = json_decode((string)($row['mod_spec'] ?? ''), true);
        $rd = is_array($spec['reading'] ?? null) ? $spec['reading'] : [];
        $key = (string)($rd['source_key'] ?? '');
        if (!preg_match('/^[A-Za-z0-9_-]{1,60}$/', $key)) {
          $key = trim(preg_replace('/[^a-z0-9]+/', '_', strtolower((string)pathinfo($f['name'], PATHINFO_FILENAME))), '_');
          $key = substr($key !== '' ? $key : 'fonte_' . $m['mod_id'], 0, 60);
        }
        $values[$m['key']] = [
          'source_key' => $key, 'title' => (string)($rd['title'] ?? $row['mod_name'] ?? $f['name']),
          'author' => $rd['author'] ?? null, 'year' => isset($rd['year']) && is_numeric($rd['year']) ? (int)$rd['year'] : null,
          'kind' => $rd['kind'] ?? null, 'method' => ($rd['method'] ?? 'pdf') === 'immagine' ? 'immagine' : 'pdf',
          'double_page' => !empty($rd['double_page']), 'mod_id' => (int)$m['mod_id'],
        ];
        $dl[] = ['key' => $m['key'], 'mod_id' => (int)$m['mod_id'], 'wp_id' => (int)$m['wp_id'], 'name' => $f['name'],
                 'size' => (float)filesize($f['fs'])];
      }
    } catch (InvalidArgumentException $e) {
      ai_json_err($e->getMessage(), 400);
    }
  }
  return [$files, $ids, $dl, $values];
}

/**
 * (2026-12-31) Fine di un lavoro di una procedura con "merge" nel manifesto ({output, into}): il file d'uscita
 * `output` si aggiunge al file SQLite di lettura del valore `into` (rl_merge, con la copia automatica), a nome di chi
 * ha lanciato il lavoro e solo se lo può ancora modificare. Ritorna il messaggio del lavoro, o null se la procedura
 * non aggiunge niente. Gli errori escono come eccezioni (il chiamante li scrive nel messaggio).
 */
function ai_proc_merge(PDO $pdo, array $cfg, int $jobId, int $uid, array $res): ?string {
  $st = $pdo->prepare("SELECT params FROM ai_jobs WHERE job_id = ?");
  $st->execute([$jobId]);
  $pp = json_decode((string)$st->fetchColumn(), true) ?: [];
  $mg = $pp['merge'] ?? null;
  if (!is_array($mg) || ($mg['output'] ?? '') === '' || ($mg['into'] ?? '') === '') return null;
  $out = $res['outputs'][$mg['output']] ?? null;
  if (!is_array($out) || empty($out['file_id'])) return t('ai.msg.merge_no_output');
  $fq = $pdo->prepare("SELECT path FROM ai_files WHERE file_id = ? AND job_id = ? AND role = 'output' AND complete = 1");
  $fq->execute([(int)$out['file_id'], $jobId]);
  $rel = $fq->fetchColumn();
  if ($rel === false) return t('ai.msg.merge_no_output');
  $modId = (int)($pp['values'][$mg['into']] ?? 0);

  require_once __DIR__ . '/edit_rights.php';
  require_once __DIR__ . '/sqlite_lib.php';
  require_once __DIR__ . '/reading_merge.php';
  $us = $pdo->prepare("SELECT * FROM users WHERE id = ?");
  $us->execute([$uid]);
  $user = $us->fetch(PDO::FETCH_ASSOC) ?: null;
  $ms = $pdo->prepare("SELECT m.wp_id, w.res_id FROM models m JOIN workpackages w ON w.wp_id = m.wp_id WHERE m.mod_id = ?");
  $ms->execute([$modId]);
  $m = $ms->fetch(PDO::FETCH_ASSOC);
  if (!$m || !ra_scope_can_edit(ra_edit_scope($pdo, $user), 'model', $modId, (int)$m['wp_id'], (int)$m['res_id'])) {
    return t('ai.msg.merge_denied');
  }
  $file = sqt_model_file($pdo, $modId, (int)$m['wp_id']);
  if (!$file || !is_file($file['fs'])) throw new RuntimeException('file di lettura non trovato');
  $db = sqt_open($file['fs']);
  sqt_upgrade($db);
  $stats = rl_merge($db, $file['fs'], ai_files_dir($cfg) . '/' . $rel);
  $db = null;
  return t('ai.msg.merge_done', [
    'file' => $file['name'], 'added' => (int)($stats['proposte'] ?? 0), 'removed' => (int)($stats['tolte'] ?? 0),
    'pages' => (int)($stats['pagine'] ?? 0), 'backup' => (string)($stats['backup'] ?? ''),
  ]);
}

// ═════════════════════════════════════════════════════════════════════════════
// Lotti (2026-12-31, _doc/arch-server-ai-spark.md §6): una procedura con "split" nel manifesto
//   "split": {"input": "nomi", "rows": 100}
// diventa un gruppo di lavori (ai_job_groups), uno per lotto di righe del file d'ingresso; le macchine che la
// offrono si prendono i lotti man mano. Finiti tutti, i file d'uscita CSV si uniscono in uno (riga d'intestazione
// una volta sola, nell'ordine dei lotti).
// ═════════════════════════════════════════════════════════════════════════════

/** Divide il file d'ingresso (CSV con intestazione, o JSON con un elenco) in lotti di $rows righe: nuovi file
 *  d'ingresso dell'utente. Ritorna [[file_id, name, righe], …] e il numero di righe in tutto. */
function ai_proc_split_file(PDO $pdo, array $cfg, int $uid, int $fileId, int $rows): array {
  $st = $pdo->prepare("SELECT path, name FROM ai_files WHERE file_id = ? AND user_id = ? AND role = 'input' AND complete = 1");
  $st->execute([$fileId, $uid]);
  $f = $st->fetch(PDO::FETCH_ASSOC);
  if (!$f) ai_json_err(t('ai.err.not_found'), 404);
  $path = ai_files_dir($cfg) . '/' . $f['path'];
  $name = (string)$f['name'];
  $raw = (string)file_get_contents($path);
  $chunks = [];
  if (strtolower(pathinfo($name, PATHINFO_EXTENSION)) === 'json') {
    $list = json_decode($raw, true);
    if (!is_array($list) || !array_is_list($list)) ai_json_err(t('ai.err.split_format', ['name' => $name]));
    foreach (array_chunk($list, $rows) as $c) $chunks[] = [json_encode($c, JSON_UNESCAPED_UNICODE), count($c)];
    $total = count($list);
  } else {
    // CSV: intestazione ripetuta in ogni lotto; separatore dalla prima riga (; , o tabulazione); campi fra
    // virgolette anche con a capo dentro (fgetcsv)
    $bom = str_starts_with($raw, "\xEF\xBB\xBF") ? "\xEF\xBB\xBF" : '';
    $first = strtok(substr($raw, strlen($bom)), "\n");
    $sep = ';';
    foreach ([';', ',', "\t"] as $c) if (substr_count((string)$first, $c) > substr_count((string)$first, $sep)) $sep = $c;
    $h = fopen('php://memory', 'w+');
    fwrite($h, substr($raw, strlen($bom)));
    rewind($h);
    $head = fgetcsv($h, 0, $sep, '"', '');
    if (!$head) ai_json_err(t('ai.err.split_format', ['name' => $name]));
    $lines = [];
    while (($r = fgetcsv($h, 0, $sep, '"', '')) !== false) if ($r !== [null]) $lines[] = $r;
    fclose($h);
    $total = count($lines);
    $out = function (array $rowsIn) use ($head, $sep, $bom): string {
      $m = fopen('php://memory', 'w+');
      fputcsv($m, $head, $sep, '"', '');
      foreach ($rowsIn as $r) fputcsv($m, $r, $sep, '"', '');
      rewind($m);
      $s = stream_get_contents($m);
      fclose($m);
      return $bom . $s;
    };
    foreach (array_chunk($lines, $rows) as $c) $chunks[] = [$out($c), count($c)];
  }
  if (!$chunks) ai_json_err(t('ai.err.split_empty', ['name' => $name]));
  $res = [];
  foreach ($chunks as $i => [$bytes, $n]) {
    [$fid, , $p] = ai_file_new($pdo, $cfg, $uid, null, 'input', '', 'file', $name, 7 * 86400);
    if (file_put_contents($p, $bytes) === false) ai_json_err(t('ai.err.files_dir'), 500);
    $pdo->prepare("UPDATE ai_files SET size = ?, complete = 1 WHERE file_id = ?")->execute([strlen($bytes), $fid]);
    $res[] = [$fid, $name, $n];
  }
  // il file intero non serve più
  $pdo->prepare("DELETE FROM ai_files WHERE file_id = ?")->execute([$fileId]);
  @unlink($path);
  return [$res, $total];
}

/** Stato del gruppo dai suoi lotti; quando tutti sono finiti unisce le uscite (di nuovo se nel frattempo un lotto
 *  è stato rifatto). Ritorna la riga di ai_job_groups aggiornata, con i conteggi. */
function ai_group_refresh(PDO $pdo, array $cfg, int $gid): ?array {
  $st = $pdo->prepare("SELECT * FROM ai_job_groups WHERE group_id = ?");
  $st->execute([$gid]);
  $g = $st->fetch(PDO::FETCH_ASSOC);
  if (!$g) return null;
  $c = ['queued' => 0, 'running' => 0, 'done' => 0, 'error' => 0, 'cancelled' => 0];
  $prog = 0; $workers = [];
  $jq = $pdo->prepare("SELECT job_id, lot, status, progress, worker, message,
                              JSON_UNQUOTE(JSON_EXTRACT(params, '$.lot.label')) AS label
                       FROM ai_jobs WHERE group_id = ? ORDER BY lot");
  $jq->execute([$gid]);
  $jobs = $jq->fetchAll(PDO::FETCH_ASSOC);
  foreach ($jobs as $j) {
    $c[$j['status']] = ($c[$j['status']] ?? 0) + 1;
    $prog += $j['status'] === 'done' ? 100 : ($j['status'] === 'running' ? (int)$j['progress'] : 0);
    if ($j['status'] === 'running' && $j['worker']) $workers[$j['worker']] = ($workers[$j['worker']] ?? 0) + 1;
  }
  $n = max(1, (int)$g['total']);
  $final = $c['queued'] + $c['running'] === 0 && count($jobs) > 0;
  // gruppo di elementi (out_key vuoto, §20.11): niente file da unire, solo lo stato finale
  if ($final && (string)$g['out_key'] === '' && ($g['status'] === 'running' || (int)$g['merged_lots'] !== $c['done'])) {
    $status = $c['done'] === count($jobs) ? 'done' : ($c['done'] > 0 || $c['error'] > 0 ? 'partial' : 'cancelled');
    $msg = t('ai.msg.items_final', ['done' => $c['done'], 'total' => $n, 'error' => $c['error'], 'cancelled' => $c['cancelled']]);
    $pdo->prepare("UPDATE ai_job_groups SET merged_lots = ?, status = ?, message = ?, finished_at = NOW(3) WHERE group_id = ?")
        ->execute([$c['done'], $status, $msg, $gid]);
    $g['status'] = $status; $g['message'] = $msg; $g['merged_lots'] = $c['done'];
  } elseif ($final && (string)$g['out_key'] !== '' && ((int)$g['result_file_id'] === 0 || (int)$g['merged_lots'] !== $c['done'])) {
    // unione delle uscite dei lotti riusciti, nell'ordine dei lotti: intestazione dal primo, poi solo le righe
    $fq = $pdo->prepare("SELECT f.path FROM ai_files f JOIN ai_jobs j ON j.job_id = f.job_id
                         WHERE j.group_id = ? AND j.status = 'done' AND f.role = 'output' AND f.out_key = ? AND f.complete = 1
                         ORDER BY j.lot");
    $fq->execute([$gid, $g['out_key']]);
    $paths = $fq->fetchAll(PDO::FETCH_COLUMN);
    if ($paths) {
      if ((int)$g['result_file_id'] > 0) {
        $old = $pdo->prepare("SELECT path FROM ai_files WHERE file_id = ?");
        $old->execute([(int)$g['result_file_id']]);
        if (($op = $old->fetchColumn()) !== false) @unlink(ai_files_dir($cfg) . '/' . $op);
        $pdo->prepare("DELETE FROM ai_files WHERE file_id = ?")->execute([(int)$g['result_file_id']]);
      }
      [$fid, , $dest] = ai_file_new($pdo, $cfg, (int)$g['user_id'], null, 'output', (string)$g['out_key'], 'file',
                                    (string)$g['out_name'], max(1, (int)($cfg['files_retention_days'] ?? 7)) * 86400);
      $out = fopen($dest, 'wb');
      foreach ($paths as $i => $rel) {
        $s = (string)@file_get_contents(ai_files_dir($cfg) . '/' . $rel);
        if ($i > 0) {
          if (str_starts_with($s, "\xEF\xBB\xBF")) $s = substr($s, 3);
          $nl = strpos($s, "\n");
          $s = $nl === false ? '' : substr($s, $nl + 1);       // intestazione (una riga: campi senza a capo)
        }
        if ($s !== '' && !str_ends_with($s, "\n")) $s .= "\n";
        fwrite($out, $s);
      }
      fclose($out);
      $pdo->prepare("UPDATE ai_files SET size = ?, complete = 1 WHERE file_id = ?")->execute([(float)filesize($dest), $fid]);
      $g['result_file_id'] = $fid;
    }
    $status = $c['done'] === count($jobs) ? 'done' : ($c['done'] > 0 || $c['error'] > 0 ? 'partial' : 'cancelled');
    $msg = t('ai.msg.group_final', ['done' => $c['done'], 'total' => $n, 'error' => $c['error'], 'cancelled' => $c['cancelled']]);
    $pdo->prepare("UPDATE ai_job_groups SET result_file_id = ?, merged_lots = ?, status = ?, message = ?, finished_at = NOW(3)
                   WHERE group_id = ?")
        ->execute([$g['result_file_id'] ?: null, $c['done'], $status, $msg, $gid]);
    $g['status'] = $status; $g['message'] = $msg; $g['merged_lots'] = $c['done'];
  } elseif (!$final && $g['status'] !== 'running') {
    $pdo->prepare("UPDATE ai_job_groups SET status = 'running', finished_at = NULL WHERE group_id = ?")->execute([$gid]);
    $g['status'] = 'running';
  }
  $g['counts'] = $c;
  $g['progress'] = (int)floor($prog / $n);
  $g['workers'] = $workers;
  $g['jobs'] = $jobs;
  return $g;
}
