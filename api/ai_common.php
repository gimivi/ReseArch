<?php
// =============================================================================
// api/ai_common.php — funzioni comuni del server AI condiviso
// =============================================================================
// Usato da api/ai_jobs.php e api/stream/ai_job.php. Solo funzioni: nessun output, nessun
// controllo di sessione (li fa chi include). _doc/arch-server-ai-spark.md
// =============================================================================
declare(strict_types=1);

const AI_KINDS   = ['chat', 'generate', 'embed', 'comfy', 'proc'];   // comfy: flusso ComfyUI di ai_flows (§15); proc: procedura certificata (§20)
const AI_CLASSES = ['realtime', 'batch'];
const AI_FINAL   = ['done', 'error', 'cancelled'];
const AI_HELP_EMBED_MODEL = 'qwen3-embedding:4b';   // modello dell'indice dell'Assistente, se cfg help.embed_model manca

/** Configurazione (cfg/cfg_ai_workers.php) o null se manca / spenta. */
function ai_cfg(): ?array {
  static $cfg = false;
  if ($cfg === false) {
    $f = __DIR__ . '/../cfg/cfg_ai_workers.php';
    $cfg = is_file($f) ? (require $f) : null;
    if (!is_array($cfg) || empty($cfg['enabled'])) $cfg = null;
  }
  return $cfg;
}

function ai_json_ok($data = null): never {
  echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}
function ai_json_err(string $msg, int $code = 400): never {
  http_response_code($code);
  echo json_encode(['success' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
  exit;
}

/**
 * Utente in sessione con l'abilitazione 'ai_server'. Ritorna l'id; altrimenti esce con errore.
 * Gli ospiti SSO (senza riga in users) non possono usare il server AI.
 */
function ai_require_user(PDO $pdo): int {
  // Programmi (es. lettore.py): Authorization: Bearer rat_… → token personale (ai_user_tokens).
  $auth = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
  if (str_starts_with($auth, 'Bearer rat_')) return ai_token_user($pdo, substr($auth, 7));

  $user = $_SESSION['user'] ?? null;
  if (!ra_session_user_ok($user) || !empty($user['guest']) || (int)($user['id'] ?? 0) <= 0) {
    ai_json_err(t('ai.err.login'), 401);
  }
  if (!user_has_perm(user_caps($pdo, $user), 'ai_server')) ai_json_err(t('ai.err.no_perm'), 403);
  return (int)$user['id'];
}

/**
 * Limiti del server AI per l'utente: il valore più alto fra i suoi profili delle abilitazioni (compresi
 * quelli che valgono per tutti; colonne ai_* di cap_profiles), altrimenti quello di cfg_ai_workers.php.
 * → ['batch_parallel', 'max_active', 'max_batch']. Una lettura per utente e richiesta.
 */
function ai_user_limits(PDO $pdo, array $cfg, int $uid): array {
  static $cache = [];
  if (isset($cache[$uid])) return $cache[$uid];
  $st = $pdo->prepare("SELECT MAX(p.ai_batch_parallel), MAX(p.ai_max_active), MAX(p.ai_max_batch)
                       FROM cap_profiles p
                       LEFT JOIN users_cap_profiles u ON u.profile_id = p.profile_id AND u.user_id = ?
                       WHERE p.is_default = 1 OR u.user_id IS NOT NULL");
  $st->execute([$uid]);
  [$bp, $ma, $mb] = $st->fetch(PDO::FETCH_NUM) ?: [null, null, null];
  return $cache[$uid] = [
    'batch_parallel' => max(1, (int)($bp ?? $cfg['batch_parallel'] ?? 2)),
    'max_active'     => max(1, (int)($ma ?? $cfg['max_active_per_user'] ?? 3)),
    'max_batch'      => max(1, (int)($mb ?? $cfg['max_batch_per_user'] ?? 200)),
  ];
}

/** Lavori batch che l'utente può avere in esecuzione insieme, su tutte le macchine. */
function ai_batch_cap(PDO $pdo, array $cfg, int $uid): int {
  return ai_user_limits($pdo, $cfg, $uid)['batch_parallel'];
}

/** Posti che un lavoratore può dare ai lavori batch (cfg workers.<nome>.batch_slots; assente = tutti). */
function ai_worker_batch_slots(array $cfg, string $worker, int $slots): int {
  $b = $cfg['workers'][$worker]['batch_slots'] ?? null;
  return $b === null ? $slots : max(0, min($slots, (int)$b));
}

/** true se la richiesta corrente è autenticata con un token personale (niente sessione). */
function ai_via_token(): bool {
  return !empty($GLOBALS['AI_TOKEN_USER']);
}

/**
 * Utente di un token personale (prefisso rat_, solo impronta SHA-256 in ai_user_tokens):
 * token non revocato, utente esistente e non sospeso con l'abilitazione 'ai_server'. Esce con 401/403.
 */
function ai_token_user(PDO $pdo, string $token): int {
  if (!preg_match('/^rat_[a-f0-9]{48}$/', $token)) ai_json_err(t('ai.err.token'), 401);
  require_once __DIR__ . '/user_status.php';   // utente sospeso: la chiave non vale (arch-permessi.md §11.10)
  // scope 'ai' (tutti i token creati prima del 2026-12-13 lo hanno) e scadenza: arch-mcp.md §5.2
  $st = $pdo->prepare("SELECT t.token_id, t.scopes, u.id, u.user_type
                       FROM ai_user_tokens t JOIN users u ON u.id = t.user_id
                       WHERE t.token_sha256 = ? AND t.revoked_at IS NULL
                         AND (t.expires_at IS NULL OR t.expires_at > NOW())
                         AND NOT " . ra_sql_locked('u'));
  $st->execute([hash('sha256', $token)]);
  $r = $st->fetch(PDO::FETCH_ASSOC);
  if (!$r) ai_json_err(t('ai.err.token'), 401);
  if (!in_array('ai', preg_split('/[\s,]+/', strtolower((string)$r['scopes'])) ?: [], true)) ai_json_err(t('ai.err.token'), 403);
  $user = ['id' => (int)$r['id'], 'user_type' => (string)$r['user_type']];
  if (!user_has_perm(user_caps($pdo, $user), 'ai_server')) ai_json_err(t('ai.err.no_perm'), 403);
  $pdo->prepare("UPDATE ai_user_tokens SET last_used_at = NOW()
                 WHERE token_id = ? AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL 5 MINUTE)")
      ->execute([(int)$r['token_id']]);
  $GLOBALS['AI_TOKEN_USER'] = (int)$r['id'];
  return (int)$r['id'];
}

/** Registro attività: con la sessione log_activity, con un token log_activity_user. */
function ai_log(int $uid, string $action, string $entityType, ?int $entityId, string $entityName, ?array $detail = null): void {
  if (!function_exists('log_activity')) require_once __DIR__ . '/log_tool.php';
  if (ai_via_token()) {
    log_activity_user($uid, $action, array_merge($detail ?? [], ['via' => 'token', 'entity' => "$entityType:$entityId", 'name' => $entityName]));
  } else {
    log_activity($action, $entityType, $entityId, $entityName, $detail);
  }
}

/**
 * Lavoratore dalle intestazioni X-AI-Worker + Authorization: Bearer <token>.
 * Ritorna [nome, voce di configurazione]; altrimenti esce con 401.
 */
function ai_require_worker(array $cfg): array {
  $name  = (string)($_SERVER['HTTP_X_AI_WORKER'] ?? '');
  $auth  = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
  $token = str_starts_with($auth, 'Bearer ') ? substr($auth, 7) : (string)($_SERVER['HTTP_X_AI_TOKEN'] ?? '');
  $w = $cfg['workers'][$name] ?? null;
  if (!preg_match('/^[a-z0-9_-]{1,64}$/i', $name) || !is_array($w) || $token === ''
      || !hash_equals((string)($w['token_sha256'] ?? ''), hash('sha256', $token))) {
    ai_json_err(t('ai.err.worker_auth'), 401);
  }
  return [$name, $w];
}

/** Lavoratori visti da poco (attivi) e non in pausa (ai_machines.paused, 2026-12-30), con classi, tipi e modelli. */
function ai_active_workers(PDO $pdo, array $cfg): array {
  $st = $pdo->prepare("SELECT w.worker, w.classes, w.kinds, w.models, w.info, w.last_seen_at FROM ai_workers w
                       LEFT JOIN ai_machines m ON m.worker = w.worker
                       WHERE w.last_seen_at >= NOW(3) - INTERVAL ? SECOND AND COALESCE(m.paused, 0) = 0
                       ORDER BY w.worker");
  $st->execute([(int)($cfg['worker_timeout_s'] ?? 60)]);
  $out = [];
  foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
    $models = json_decode((string)$r['models'], true);
    $info   = json_decode((string)$r['info'], true);
    $out[] = [
      'worker'  => $r['worker'],
      'classes' => array_values(array_filter(explode(',', (string)$r['classes']))),
      'kinds'   => array_values(array_filter(explode(',', (string)$r['kinds']))),
      'models'  => is_array($models) ? $models : [],
      'info'    => is_array($info) ? $info : [],
      'last_seen_at' => $r['last_seen_at'],
    ];
  }
  return $out;
}

/** Nomi dei modelli di un lavoratore (la lista può contenere stringhe o oggetti {name}). */
function ai_model_names(array $models): array {
  $n = [];
  foreach ($models as $m) {
    $name = is_array($m) ? (string)($m['name'] ?? '') : (string)$m;
    if ($name !== '') $n[] = $name;
  }
  return $n;
}

/** C'è un lavoratore attivo che serve questa classe, questo tipo e (se dato) questo modello? */
function ai_worker_available(array $workers, string $class, string $kind, string $model): bool {
  foreach ($workers as $w) {
    if (!in_array($class, $w['classes'], true) || !in_array($kind, $w['kinds'], true)) continue;
    if ($model === '' || in_array($model, ai_model_names($w['models']), true)) return true;
  }
  return false;
}

/**
 * Mette un lavoro nella coda per conto dell'utente (usato dai servizi del server, es. api/ai_help.php).
 * Controlla classe/tipo, limite di lavori attivi e lavoratore disponibile. Ritorna job_id o esce con errore.
 */
function ai_submit_job(PDO $pdo, array $cfg, int $uid, string $class, string $kind, string $model, array $params): int {
  if (!in_array($class, AI_CLASSES, true)) ai_json_err(t('ai.err.bad_class', ['class' => $class, 'valid' => implode(', ', AI_CLASSES)]));
  if (!in_array($kind, AI_KINDS, true))    ai_json_err(t('ai.err.bad_kind',  ['kind' => $kind,  'valid' => implode(', ', AI_KINDS)]));
  $lim = ai_user_limits($pdo, $cfg, $uid);
  $max = $class === 'batch' ? $lim['max_batch'] : $lim['max_active'];
  $st = $pdo->prepare("SELECT COUNT(*) FROM ai_jobs WHERE user_id = ? AND job_class = ? AND status IN ('queued','running')");
  $st->execute([$uid, $class]);
  if ((int)$st->fetchColumn() >= $max) ai_json_err(t('ai.err.too_many', ['n' => $max]), 429);
  if (!ai_worker_available(ai_active_workers($pdo, $cfg), $class, $kind, $model)) {
    ai_json_err(t('ai.err.no_worker', ['class' => $class, 'model' => $model !== '' ? $model : '—']), 503);
  }
  $pdo->prepare("INSERT INTO ai_jobs (user_id, job_class, kind, model, params) VALUES (?,?,?,?,?)")
      ->execute([$uid, $class, $kind, $model, json_encode($params, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)]);
  return (int)$pdo->lastInsertId();
}

/**
 * Aspetta la fine di un lavoro (interrogando la tabella). Ritorna il risultato decodificato;
 * esce con errore se il lavoro fallisce o non finisce entro $timeoutS secondi (e lo annulla).
 */
function ai_wait_job(PDO $pdo, int $jobId, float $timeoutS = 60.0): array {
  $st = $pdo->prepare("SELECT status, message, result FROM ai_jobs WHERE job_id = ?");
  $deadline = microtime(true) + $timeoutS;
  do {
    $st->execute([$jobId]);
    $j = $st->fetch(PDO::FETCH_ASSOC);
    if (!$j) ai_json_err(t('ai.err.not_found'), 404);
    if ($j['status'] === 'done') {
      $r = json_decode((string)$j['result'], true);
      return is_array($r) ? $r : [];
    }
    if (in_array($j['status'], ['error', 'cancelled'], true)) ai_json_err('AI: ' . ($j['message'] ?: $j['status']), 502);
    usleep(150000);
  } while (microtime(true) < $deadline);
  $pdo->prepare("UPDATE ai_jobs SET status = 'cancelled', finished_at = NOW(3) WHERE job_id = ? AND status IN ('queued','running')")
      ->execute([$jobId]);
  ai_json_err(t('ai.err.timeout'), 504);
}

// ═════════════════════════════════════════════════════════════════════════════
// FLUSSI COMFYUI E FILE DEI LAVORI (_doc/arch-server-ai-spark.md §5)
// ═════════════════════════════════════════════════════════════════════════════
const AI_FLOW_INPUTS  = ['ReseArchTextInput' => 'text', 'ReseArchNumberInput' => 'number', 'ReseArchImageInput' => 'image'];
const AI_FLOW_OUTPUTS = ['ReseArchTextOutput' => 'text', 'ReseArchNumberOutput' => 'number', 'ReseArchImageOutput' => 'image',
                         'ReseArchModelOutput' => 'model', 'ReseArchDepthOutput' => 'depth'];
const AI_FLOW_PUBLISH = 'ReseArchPublish';
const AI_MODEL_EXT    = '/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i';

/** Cartella dei file dei lavori (fuori dall'app; protetta da web.config/.htaccess creati qui). */
function ai_files_dir(array $cfg, bool $soft = false): string {
  $dir = rtrim((string)($cfg['files_dir'] ?? (dirname(__DIR__, 2) . '/RA_AI_files')), '/\\');
  if (!is_dir($dir)) {
    @mkdir($dir, 0750, true);
    @file_put_contents($dir . '/web.config', "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<configuration><system.webServer><security><requestFiltering><fileExtensions allowUnlisted=\"false\" /></requestFiltering></security></system.webServer></configuration>\n");
    @file_put_contents($dir . '/.htaccess', "Require all denied\n");
  }
  if (!is_dir($dir) || !is_writable($dir)) {
    if ($soft) return '';
    ai_json_err(t('ai.err.files_dir'), 500);
  }
  return $dir;
}

/** Nome di file sicuro, con estensione (max 120 caratteri). */
function ai_safe_filename(string $name, string $fallback = 'file.bin'): string {
  $name = preg_replace('/[^A-Za-z0-9._-]+/', '_', basename(str_replace('\\', '/', $name)));
  $name = trim((string)$name, '._');
  return $name === '' ? $fallback : substr($name, -120);
}

/** Nuova riga di ai_files (file ancora da scrivere): [file_id, token, percorso assoluto]. */
function ai_file_new(PDO $pdo, array $cfg, int $uid, ?int $jobId, string $role, string $key, string $kind,
                     string $name, int $ttlS): array {
  $dir   = ai_files_dir($cfg);
  $token = bin2hex(random_bytes(16));
  $name  = ai_safe_filename($name);
  $sub   = date('Ym');
  if (!is_dir("$dir/$sub")) @mkdir("$dir/$sub", 0750, true);
  $rel = "$sub/$token-$name";
  $pdo->prepare("INSERT INTO ai_files (token, user_id, job_id, role, out_key, kind, name, path, expires_at)
                 VALUES (?,?,?,?,?,?,?,?, NOW() + INTERVAL ? SECOND)")
      ->execute([$token, $uid, $jobId, $role, substr($key, 0, 80), substr($kind, 0, 16), $name, $rel, max(60, $ttlS)]);
  return [(int)$pdo->lastInsertId(), $token, "$dir/$rel"];
}

/** URL relativo alla cartella dell'app; finisce con il nome vero (i caricatori 3D guardano l'estensione). */
function ai_file_url(string $token, string $name): string {
  return 'api/ai_file.php?t=' . $token . '&n=' . rawurlencode($name);
}

/**
 * Analizza un flusso pubblicato (formato API di ComfyUI): ingressi, uscite e requisiti.
 * Toglie il nodo Publish. Ritorna [prompt, inputs, outputs, requires] o lancia RuntimeException.
 */
function ai_flow_parse(array $prompt): array {
  $inputs = []; $outputs = []; $nodes = []; $files = [];
  foreach ($prompt as $id => $node) {
    if (!is_array($node) || !is_string($node['class_type'] ?? null)) throw new RuntimeException("nodo $id non valido");
    $cls = $node['class_type'];
    if ($cls === AI_FLOW_PUBLISH) { unset($prompt[$id]); continue; }
    $nodes[$cls] = true;
    $key = trim((string)($node['inputs']['key'] ?? ''));
    if (isset(AI_FLOW_INPUTS[$cls]) && $key !== '')  $inputs[]  = ['key' => $key, 'kind' => AI_FLOW_INPUTS[$cls],  'node' => (string)$id];
    if (isset(AI_FLOW_OUTPUTS[$cls]) && $key !== '') $outputs[] = ['key' => $key, 'kind' => AI_FLOW_OUTPUTS[$cls], 'node' => (string)$id];
    foreach ((array)($node['inputs'] ?? []) as $v) {
      if (is_string($v) && preg_match(AI_MODEL_EXT, $v)) $files[$v] = true;
    }
  }
  if (!$outputs) throw new RuntimeException('il flusso non ha nodi ReseArch Output');
  foreach ([$inputs, $outputs] as $list) {
    $k = array_column($list, 'key');
    if (count($k) !== count(array_unique($k))) throw new RuntimeException('key ripetute fra gli ingressi o fra le uscite');
  }
  usort($inputs, fn($a, $b) => strcmp($a['key'], $b['key']));
  usort($outputs, fn($a, $b) => strcmp($a['key'], $b['key']));
  $req = ['nodes' => array_keys($nodes), 'files' => array_keys($files)];
  sort($req['nodes']); sort($req['files']);
  return [$prompt, $inputs, $outputs, $req];
}

/**
 * Requisiti scritti da ReseArch Publish (research_bridge/store.py environment), ripuliti:
 * {comfyui, core:[classi], packs:{nome:{nodes:[…], repo}}, files:{file:{folder, size}}}.
 */
function ai_flow_env(array $e): array {
  $str = fn($v, int $max = 200) => is_scalar($v) ? mb_substr((string)$v, 0, $max) : null;
  $out = ['comfyui' => $str($e['comfyui'] ?? null, 40), 'core' => [], 'packs' => [], 'files' => []];
  foreach (array_slice((array)($e['core'] ?? []), 0, 300) as $c) if (is_string($c)) $out['core'][] = $str($c);
  foreach (array_slice((array)($e['packs'] ?? []), 0, 100, true) as $name => $p) {
    if (!is_array($p)) continue;
    $repo = $str($p['repo'] ?? null, 500);
    $out['packs'][$str($name)] = [
      'nodes' => array_values(array_filter(array_map(fn($c) => is_string($c) ? $str($c) : null, array_slice((array)($p['nodes'] ?? []), 0, 300)))),
      'repo'  => ($repo && preg_match('~^(https://|git@)~', $repo)) ? $repo : null,
    ];
  }
  foreach (array_slice((array)($e['files'] ?? []), 0, 200, true) as $fn => $f) {
    if (!is_array($f)) continue;
    $folder = $str($f['folder'] ?? null, 80);
    $out['files'][$str($fn, 255)] = [
      'folder' => ($folder !== null && preg_match('/^[A-Za-z0-9_.-]+$/', $folder)) ? $folder : null,
      'size'   => is_numeric($f['size'] ?? null) ? (float)$f['size'] : null,   // float: file oltre 2 GB su PHP a 32 bit
    ];
  }
  return $out;
}

/** Flusso attivo per nome (con i campi JSON decodificati) o null. */
function ai_flow_by_name(PDO $pdo, string $name): ?array {
  $st = $pdo->prepare("SELECT flow_id, name, description, prompt, inputs, outputs, requires, version
                       FROM ai_flows WHERE name = ? AND enabled = 1");
  $st->execute([$name]);
  $f = $st->fetch(PDO::FETCH_ASSOC);
  if (!$f) return null;
  foreach (['prompt', 'inputs', 'outputs', 'requires'] as $k) $f[$k] = json_decode((string)$f[$k], true) ?: [];
  return $f;
}

/**
 * Pulizia dei file (al più una volta al minuto, chiamata da action=claim): cancella i file scaduti,
 * gli ingressi di lavori finiti da un'ora e i caricamenti lasciati a metà; manda l'e-mail per i
 * risultati che scadono entro warn_days giorni.
 */
function ai_files_housekeeping(PDO $pdo, array $cfg): void {
  // senza cartella (ComfyUI non ancora usato o cartella non scrivibile) non si ferma la coda di Ollama
  $dir = ai_files_dir($cfg, true);
  if ($dir === '') return;
  $stamp = "$dir/.pulizia";
  if (is_file($stamp) && time() - (int)filemtime($stamp) < 60) return;
  @touch($stamp);

  $st = $pdo->query("SELECT f.file_id, f.path FROM ai_files f LEFT JOIN ai_jobs j ON j.job_id = f.job_id
                     WHERE f.expires_at < NOW()
                        OR (f.role = 'input' AND (j.job_id IS NULL OR (j.status IN ('done','error','cancelled') AND j.finished_at < NOW() - INTERVAL 1 HOUR)) AND f.created_at < NOW() - INTERVAL 1 HOUR)
                        OR (f.complete = 0 AND f.created_at < NOW() - INTERVAL 1 DAY)
                     LIMIT 200");
  $del = $pdo->prepare("DELETE FROM ai_files WHERE file_id = ?");
  foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
    $p = "$dir/" . $f['path'];
    if (is_file($p)) @unlink($p);
    $del->execute([(int)$f['file_id']]);
  }

  // e-mail: risultati che scadono presto, una per utente
  $days = max(1, (int)($cfg['files_warn_days'] ?? 2));
  $st = $pdo->prepare("SELECT f.file_id, f.user_id, f.token, f.name, f.out_key, f.expires_at, u.email, u.first_name
                       FROM ai_files f JOIN users u ON u.id = f.user_id
                       WHERE f.role = 'output' AND f.complete = 1 AND f.warned_at IS NULL
                         AND f.expires_at < NOW() + INTERVAL ? DAY
                       ORDER BY f.user_id, f.expires_at LIMIT 300");
  $st->execute([$days]);
  $byUser = [];
  foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $byUser[(int)$r['user_id']][] = $r;
  if (!$byUser) return;
  require_once __DIR__ . '/mail_helper.php';
  $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
  $base  = $https . '://' . ($_SERVER['HTTP_HOST'] ?? '') . rtrim(dirname(dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/api/x.php'))), '/\\') . '/';
  $mark = $pdo->prepare("UPDATE ai_files SET warned_at = NOW() WHERE file_id = ?");
  foreach ($byUser as $rows) {
    $email = (string)$rows[0]['email'];
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) { foreach ($rows as $r) $mark->execute([(int)$r['file_id']]); continue; }
    $li = ''; $txt = '';
    foreach ($rows as $r) {
      $url = $base . ai_file_url($r['token'], $r['name']);
      $li  .= '<li><a href="' . htmlspecialchars($url) . '">' . htmlspecialchars($r['name']) . '</a> — '
            . htmlspecialchars(t('ai.files.mail_expires', ['date' => $r['expires_at']])) . '</li>';
      $txt .= "- {$r['name']}: $url (" . t('ai.files.mail_expires', ['date' => $r['expires_at']]) . ")\n";
    }
    $intro = t('ai.files.mail_intro', ['name' => (string)$rows[0]['first_name'], 'n' => count($rows), 'days' => $days]);
    $html = '<p>' . htmlspecialchars($intro) . '</p><ul>' . $li . '</ul><p>' . htmlspecialchars(t('ai.files.mail_hint')) . '</p>';
    // segnati comunque: un invio non riuscito (errore nel log del server) non si ripete ogni minuto
    mail_send_one($email, t('ai.files.mail_subject'), $html, $intro . "\n\n" . $txt . "\n" . t('ai.files.mail_hint'));
    foreach ($rows as $r) $mark->execute([(int)$r['file_id']]);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// PAUSA DELLA CODA PER AGGIORNAMENTO (_doc/arch-server-ai-spark.md §3)
// ═════════════════════════════════════════════════════════════════════════════
// Su IIS un file PHP in esecuzione non si sovrascrive (FTP 550): i worker tengono quasi sempre aperto
// api/ai_jobs.php con il long polling di claim. In pausa il server risponde subito «pausa» e i worker
// aspettano senza chiamare: dopo ~30 s i file si caricano. La pausa sta in un file (non nel database, non
// in un file PHP da aggiornare) e scade da sola.
const AI_PAUSE_WORKER_WAIT = 40;   // secondi di attesa dei worker (< worker_timeout_s: restano «attivi»)

/** Secondi di pausa rimasti (0 = coda attiva). */
function ai_queue_pause_left(array $cfg): int {
  $dir = ai_files_dir($cfg, true);
  if ($dir === '' || !is_file("$dir/.pausa")) return 0;
  $until = (int)@file_get_contents("$dir/.pausa");
  return max(0, $until - time());
}

/** Mette in pausa per $seconds secondi (0 = riprende). */
function ai_queue_pause_set(array $cfg, int $seconds): void {
  $dir = ai_files_dir($cfg);
  if ($seconds <= 0) { @unlink("$dir/.pausa"); @unlink("$dir/.ultima_richiesta"); return; }
  file_put_contents("$dir/.pausa", (string)(time() + $seconds), LOCK_EX);
  @touch("$dir/.ultima_richiesta");
}

/** In pausa: segna l'ora dell'ultima richiesta di un worker (la finestra mostra quando sono tutti fermi). */
function ai_queue_pause_touch(array $cfg): void {
  $dir = ai_files_dir($cfg, true);
  if ($dir !== '') @touch("$dir/.ultima_richiesta");
}

/** Stato per la finestra AI tools: pausa rimasta, secondi dall'ultima richiesta di un worker. */
function ai_queue_pause_state(array $cfg): array {
  $left = ai_queue_pause_left($cfg);
  $dir  = ai_files_dir($cfg, true);
  $last = ($left && $dir !== '' && is_file("$dir/.ultima_richiesta")) ? time() - (int)filemtime("$dir/.ultima_richiesta") : null;
  return ['paused_left_s' => $left, 'last_worker_request_s' => $last];
}
