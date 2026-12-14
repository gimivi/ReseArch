<?php
// =============================================================================
// api/ai_help.php — aiuto sulla piattaforma con il server AI (RAG sulle guide help-*.html)
// =============================================================================
// _doc/arch-server-ai-spark.md §12. Sessione + abilitazione 'ai_server'; costruzione dell'indice
// solo per l'amministratore (user_type X).
//
//   GET  action=status                    → indice in uso, eventuale costruzione in corso, modelli
//   POST action=prepare       (admin)     → legge le guide, le divide in passi, apre una costruzione;
//                                           nodes? = schede dei nodi dei flow (dal nodo AI/Help/Rebuild,
//                                           un passo per nodo, page_key 'fle-nodes', url vuoto)
//                                           → {build_id, pages, nodes, chunks}
//   POST action=step          (admin)     build_id → calcola i vettori del gruppo successivo di passi
//                                           (un lavoro "embed" sul server AI; gruppo limitato anche dalla
//                                           lunghezza del testo) → {done, chars, remaining, total, ms_embed, ms_write}
//                                           Da ripetere finché remaining = 0 (nodo AI/Help/Rebuild).
//   POST action=finish        (admin)     build_id → mette in uso l'indice completo e cancella il precedente
//                                           → {deleted, ms}
//   POST action=retrieve      question, k?  → {passages: [{n, title, section, page_key, lang, url, score, text}]}
//                                           solo i passi, senza risposta (strumento help_search di api/mcp.php)
//   POST action=ask           question, model?  → {job_id, sources}; la risposta si legge in
//                                           streaming da api/stream/ai_job.php?id=job_id
//
// Le guide sono i modelli il cui file si chiama help-*.html (anche .en.html), letti dalla cartella
// dei dati. Stesso file in più WP: si prende una volta sola. I vettori sono normalizzati (coseno =
// prodotto scalare) e salvati come float32. Tabelle: install/upgrade/2026-12-11_ai_help.sql
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (session_status() === PHP_SESSION_NONE) session_start();
require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/app_catalog.php';
require_once __DIR__ . '/ai_common.php';

$cfg = ai_cfg();
if (!$cfg) ai_json_err(t('ai.err.unavailable'), 503);
$paths = $_SESSION['paths'] ?? [];
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';

$uid     = ai_require_user($pdo);
$isAdmin = (($_SESSION['user']['user_type'] ?? '') === 'X');
$isPost  = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$in      = $isPost ? (json_decode((string)file_get_contents('php://input'), true) ?: $_POST) : [];
$action  = (string)($_GET['action'] ?? $in['action'] ?? '');

$H = array_merge([
  'embed_model'  => 'qwen3-embedding:4b',
  'query_prefix' => "Instruct: Given a question about the ReseArch platform, retrieve the help passages that answer it\nQuery: ",
  'chat_model'   => '',
  'top_k'        => 6,
  'num_ctx'      => 16384,
  'batch'        => 32,
], (array)($cfg['help'] ?? []));

const HELP_CHUNK_CHARS = 1200;
const HELP_EMBED_CHARS = 24000;   // testo massimo di un gruppo di passi mandato al calcolo dei vettori

// ── vettori ──────────────────────────────────────────────────────────────────
function hv_norm(array $v): array {
  $s = 0.0; foreach ($v as $x) $s += $x * $x;
  $n = sqrt($s) ?: 1.0;
  return array_map(fn($x) => (float)$x / $n, $v);
}
function hv_pack(array $v): string { return pack('g*', ...$v); }
function hv_unpack(string $b): array { return array_values(unpack('g*', $b)); }

/** Calcola i vettori di più testi con un lavoro "embed" sul server AI (realtime: risposta rapida). */
function help_embed(PDO $pdo, array $cfg, int $uid, string $model, array $texts, float $timeout): array {
  $job = ai_submit_job($pdo, $cfg, $uid, 'realtime', 'embed', $model, ['input' => array_values($texts)]);
  $res = ai_wait_job($pdo, $job, $timeout);
  $emb = $res['embeddings'] ?? null;
  if (!is_array($emb) || count($emb) !== count($texts)) ai_json_err(t('ai.err.embed_failed'), 502);
  $pdo->prepare("UPDATE ai_jobs SET params = '{}', result = NULL WHERE job_id = ?")->execute([$job]);   // niente da conservare
  return array_map('hv_norm', $emb);
}

// ── guide: elenco e testo ────────────────────────────────────────────────────
/** Modelli help-*.html con il percorso del file e l'indirizzo web (un file per nome).
 *  mod_filename può contenere una sottocartella (05_ReseArch_Help_Pages.sql scrive 'Help/help-….html'):
 *  si usa il percorso intero, come resolve_model_web_url() in ui/modal_tree_obj_tools.php. */
function help_files(PDO $pdo, array $paths): array {
  $dataPath = (string)($paths['data_path'] ?? '');
  if ($dataPath === '') return [];
  $baseFs = rtrim((string)$_SERVER['DOCUMENT_ROOT'], '\\/') . $dataPath;
  $rows = $pdo->query("SELECT m.mod_id, m.mod_filename, rf.folder_name AS rf, wf.folder_name AS wf, sf.folder_name AS sf
                       FROM models m
                       JOIN workpackages w ON w.wp_id = m.wp_id
                       JOIN researches r   ON r.res_id = w.res_id
                       JOIN folders rf ON rf.folder_id = r.res_folder_id
                       JOIN folders wf ON wf.folder_id = w.wp_folder_id
                       JOIN folders sf ON sf.folder_id = m.mod_folder_id
                       WHERE m.mod_filename LIKE '%help-%.html'
                       ORDER BY m.mod_id")->fetchAll(PDO::FETCH_ASSOC);
  $out = [];
  foreach ($rows as $r) {
    // percorso relativo del file nella cartella del modello, anche con sottocartelle
    $rel = explode('/', ltrim((string)$r['mod_filename'], '/'));
    $file = (string)end($rel);
    if (!preg_match('/^help-.+\.html$/i', $file)) continue;
    if (isset($out[$file])) continue;
    $segs = array_merge([(string)$r['rf'], (string)$r['wf'], (string)$r['sf']], $rel);
    $bad = false;
    foreach ($segs as $s) if ($s === '' || preg_match('#[\\\\/]|^\.+$#', $s)) $bad = true;
    if ($bad) continue;
    $fs = $baseFs . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $segs);
    if (!is_file($fs)) continue;
    $url = rtrim($dataPath, '/') . '/' . implode('/', array_map('rawurlencode', $segs));
    $out[$file] = ['mod_id' => (int)$r['mod_id'], 'file' => $file, 'fs' => $fs, 'url' => $url];
  }
  return array_values($out);
}

function help_clean(string $s): string {
  return trim(preg_replace('/\s+/u', ' ', html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8')));
}

/** Divide una guida in passi: un passo per sezione (h1-h3), spezzato se troppo lungo. */
function help_chunks_of(string $html): array {
  $doc = new DOMDocument();
  libxml_use_internal_errors(true);
  $doc->loadHTML('<?xml encoding="utf-8"?>' . $html, LIBXML_NOWARNING | LIBXML_NOERROR);
  libxml_clear_errors();
  $xp = new DOMXPath($doc);
  foreach (iterator_to_array($xp->query('//script|//style|//template|//nav')) as $n) $n->parentNode?->removeChild($n);
  $title = help_clean((string)($xp->query('//title')->item(0)?->textContent ?? ''));

  $sections = [];
  $cur = ['section' => '', 'anchor' => '', 'parts' => []];
  $blocks = $xp->query('//h1|//h2|//h3|//h4|//h5|//h6|//p|//li|//pre|//td|//th|//dt|//dd|//blockquote|//figcaption');
  $container = ['li', 'td', 'th', 'dd', 'blockquote', 'pre'];
  foreach ($blocks as $el) {
    // un blocco dentro un altro blocco già preso (p dentro li…) si salta: il testo c'è già
    for ($a = $el->parentNode; $a; $a = $a->parentNode) {
      if ($a instanceof DOMElement && in_array(strtolower($a->nodeName), $container, true)) continue 2;
    }
    $tag = strtolower($el->nodeName);
    $txt = help_clean($el->textContent);
    if ($txt === '') continue;
    if (in_array($tag, ['h1', 'h2', 'h3'], true)) {
      if ($cur['parts']) $sections[] = $cur;
      if ($title === '' && $tag === 'h1') $title = $txt;
      $cur = ['section' => mb_substr($txt, 0, 250), 'anchor' => $el instanceof DOMElement ? (string)$el->getAttribute('id') : '', 'parts' => []];
      continue;
    }
    $cur['parts'][] = $txt;
  }
  if ($cur['parts']) $sections[] = $cur;

  $chunks = [];
  foreach ($sections as $s) {
    $buf = '';
    foreach ($s['parts'] as $p) {
      if ($buf !== '' && mb_strlen($buf) + mb_strlen($p) > HELP_CHUNK_CHARS) {
        $chunks[] = ['section' => $s['section'], 'anchor' => $s['anchor'], 'body' => $buf];
        $buf = '';
      }
      $buf .= ($buf === '' ? '' : "\n") . mb_substr($p, 0, HELP_CHUNK_CHARS * 2);
    }
    if ($buf !== '') $chunks[] = ['section' => $s['section'], 'anchor' => $s['anchor'], 'body' => $buf];
  }
  return ['title' => mb_substr($title, 0, 250), 'chunks' => $chunks];
}

/** Testo della scheda di un nodo dei flow (mandata dal nodo AI/Help/Rebuild, come il pannello Help del nodo). */
function help_node_card(array $n): ?array {
  $s = fn($v, int $max) => mb_substr(help_clean((string)$v), 0, $max);
  $type = $s($n['type'] ?? '', 190);
  if ($type === '') return null;
  $title = $s($n['title'] ?? '', 120);
  $lines = ["Nodo dei flow (Flow Editor): $type" . ($title !== '' ? " — titolo «{$title}»" : '')];
  $desc = $s($n['desc'] ?? '', 1500);
  if ($desc !== '') $lines[] = $desc;
  foreach (['inputs' => 'Ingressi', 'outputs' => 'Uscite'] as $k => $label) {
    $ports = array_slice(is_array($n[$k] ?? null) ? $n[$k] : [], 0, 40);
    if (!$ports) { $lines[] = "$label: nessuno"; continue; }
    $lines[] = "$label:";
    foreach ($ports as $p) {
      if (!is_array($p)) continue;
      $help = $s($p['help'] ?? '', 400);
      $lines[] = '- ' . $s($p['name'] ?? '', 80) . ' (tipo ' . $s($p['type'] ?? 'any', 60) . ')' . ($help !== '' ? ": $help" : '');
    }
  }
  $props = array_slice(is_array($n['properties'] ?? null) ? $n['properties'] : [], 0, 30);
  if ($props) {
    $lines[] = 'Proprietà:';
    foreach ($props as $p) if (is_array($p)) $lines[] = '- ' . $s($p['name'] ?? '', 80) . ': ' . $s($p['help'] ?? '', 300);
  }
  return ['section' => $type, 'body' => mb_substr(implode("\n", $lines), 0, 6000)];
}

/** Sostituisce il contenuto di fle_node_catalog con le schede mandate dal Rebuild. */
function help_save_node_catalog(PDO $pdo, array $catalog): void {
  $s = fn($v, int $max) => mb_substr(help_clean((string)$v), 0, $max);
  $ports = function ($list) use ($s): array {
    $out = [];
    foreach (array_slice(is_array($list) ? $list : [], 0, 60) as $p) {
      if (!is_array($p)) continue;
      $out[] = ['name' => $s($p['name'] ?? '', 80), 'type' => $s($p['type'] ?? 'any', 60), 'help' => $s($p['help'] ?? '', 600)];
    }
    return $out;
  };
  $pdo->beginTransaction();
  try {
    $pdo->exec("DELETE FROM fle_node_catalog");
    $st = $pdo->prepare("INSERT INTO fle_node_catalog (node_type, title, family, descr, card) VALUES (?,?,?,?,?)");
    foreach ($catalog as [$type, $card]) {
      $widgets = [];
      foreach (array_slice(is_array($card['widgets'] ?? null) ? $card['widgets'] : [], 0, 40) as $w) {
        if (!is_array($w)) continue;
        $row = ['name' => $s($w['name'] ?? '', 80), 'type' => $s($w['type'] ?? '', 30), 'property' => $s($w['property'] ?? '', 80)];
        if (is_array($w['values'] ?? null)) $row['values'] = array_map(fn($v) => $s($v, 80), array_slice($w['values'], 0, 50));
        $widgets[] = $row;
      }
      $props = [];
      foreach (array_slice(is_array($card['properties'] ?? null) ? $card['properties'] : [], 0, 40) as $p) {
        if (is_array($p)) $props[] = ['name' => $s($p['name'] ?? '', 80), 'help' => $s($p['help'] ?? '', 600)];
      }
      $json = json_encode([
        'inputs'     => $ports($card['inputs'] ?? []),
        'outputs'    => $ports($card['outputs'] ?? []),
        'properties' => $props,
        'defaults'   => is_array($card['defaults'] ?? null) ? $card['defaults'] : new stdClass(),
        'widgets'    => $widgets,
      ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR);
      if ($json === false || strlen($json) > 200000) continue;
      $family = str_contains($type, '/') ? substr($type, 0, (int)strrpos($type, '/')) : '';
      $st->execute([$type, $s($card['title'] ?? '', 190), mb_substr($family, 0, 190), $s($card['desc'] ?? '', 4000), $json]);
    }
    $pdo->commit();
  } catch (Throwable $e) {
    $pdo->rollBack();
    error_log('ai_help: fle_node_catalog: ' . $e->getMessage());   // l'indice dell'Assistente si costruisce lo stesso
  }
}

/**
 * Passi dell'indice più vicini alla domanda (coseno; +0,02 alla lingua dell'utente; spinta alle
 * schede dei nodi nominati nella domanda). Usato da ask e retrieve.
 */
function help_retrieve(PDO $pdo, array $cfg, int $uid, array $H, array $b, string $q, int $k): array {
    // 1. vettore della domanda (stesso modello dell'indice)
    $qv = help_embed($pdo, $cfg, $uid, (string)$b['embed_model'], [(string)$H['query_prefix'] . $q], 60.0)[0];

    // 2. passi più vicini (coseno); piccolo vantaggio ai passi nella lingua dell'utente
    $lang = ra_lang_short(ra_lang());
    $st = $pdo->prepare("SELECT chunk_id, file, page_key, lang, page_title, section, url, body, embedding
                         FROM ai_help_chunks WHERE build_id = ? AND embedding IS NOT NULL");
    $st->execute([(int)$b['build_id']]);
    $scored = [];
    $dims = count($qv);
    while ($r = $st->fetch(PDO::FETCH_ASSOC)) {
      $v = hv_unpack((string)$r['embedding']);
      if (count($v) !== $dims) continue;
      $s = 0.0;
      for ($i = 0; $i < $dims; $i++) $s += $v[$i] * $qv[$i];
      if ($r['lang'] === $lang) $s += 0.02;
      // scheda di un nodo nominato nella domanda (tipo intero o ultime due parti, es. "Pick/GetAll"):
      // deve arrivare al modello anche se il testo della domanda parla d'altro (collegare A a B)
      if ($r['page_key'] === 'fle-nodes') {
        $segs = explode('/', (string)$r['section']);
        $short = implode('/', array_slice($segs, -2));
        if (mb_stripos($q, (string)$r['section']) !== false) $s += 0.3;
        elseif (count($segs) > 2 && mb_strlen($short) >= 6 && mb_stripos($q, $short) !== false) $s += 0.2;
      }
      unset($r['embedding']);
      $r['score'] = $s;
      $scored[] = $r;
    }
    usort($scored, fn($a, $c) => $c['score'] <=> $a['score']);
    return array_slice($scored, 0, max(1, min(20, $k)));

}

function help_embed_text(array $c): string {
  return trim($c['page_title'] . ($c['section'] !== '' ? ' — ' . $c['section'] : '')) . "\n" . $c['body'];
}

/** Indice pronto in uso (o null). */
function help_ready_build(PDO $pdo): ?array {
  $b = $pdo->query("SELECT * FROM ai_help_builds WHERE status = 'ready' ORDER BY build_id DESC LIMIT 1")->fetch(PDO::FETCH_ASSOC);
  return $b ?: null;
}

switch ($action) {

  case 'status': {
    $ready = help_ready_build($pdo);
    $building = $pdo->query("SELECT build_id, embed_model, chunks, created_at FROM ai_help_builds WHERE status = 'building' ORDER BY build_id DESC LIMIT 1")->fetch(PDO::FETCH_ASSOC) ?: null;
    if ($building) {
      $st = $pdo->prepare("SELECT COUNT(*) FROM ai_help_chunks WHERE build_id = ? AND embedding IS NULL");
      $st->execute([(int)$building['build_id']]);
      $building['remaining'] = (int)$st->fetchColumn();
    }
    ai_json_ok(['ready' => $ready, 'building' => $building, 'embed_model' => $H['embed_model'],
                'chat_model' => $H['chat_model'], 'is_admin' => $isAdmin]);
  }

  case 'prepare': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
    @set_time_limit(120);
    $files = help_files($pdo, $paths);
    if (!$files) ai_json_err(t('ai.err.no_help_files'), 404);
    // costruzioni rimaste a metà: via
    $pdo->exec("DELETE c FROM ai_help_chunks c JOIN ai_help_builds b ON b.build_id = c.build_id WHERE b.status = 'building'");
    $pdo->exec("DELETE FROM ai_help_builds WHERE status = 'building'");
    $pdo->prepare("INSERT INTO ai_help_builds (embed_model, created_by) VALUES (?, ?)")->execute([$H['embed_model'], $uid]);
    $bid = (int)$pdo->lastInsertId();
    $ins = $pdo->prepare("INSERT INTO ai_help_chunks (build_id, mod_id, file, page_key, lang, page_title, section, anchor, url, body)
                          VALUES (?,?,?,?,?,?,?,?,?,?)");
    $pages = 0; $n = 0;
    foreach ($files as $f) {
      $html = (string)@file_get_contents($f['fs']);
      if ($html === '') continue;
      $page = help_chunks_of($html);
      if (!$page['chunks']) continue;
      $pages++;
      $lang = preg_match('/\.([a-z]{2})\.html$/i', $f['file'], $m) ? strtolower($m[1]) : 'it';
      $key  = preg_replace('/(\.[a-z]{2})?\.html$/i', '', $f['file']);
      foreach ($page['chunks'] as $c) {
        $ins->execute([$bid, $f['mod_id'], $f['file'], $key, $lang, $page['title'] ?: $key, $c['section'],
                       mb_substr($c['anchor'], 0, 190), $f['url'] . ($c['anchor'] !== '' ? '#' . rawurlencode($c['anchor']) : ''), $c['body']]);
        $n++;
      }
    }
    // schede dei nodi dei flow (dal nodo AI/Help/Rebuild): un passo per nodo, senza pagina da aprire
    $nodes = 0;
    $cards = is_array($in['nodes'] ?? null) ? array_slice($in['nodes'], 0, 3000) : [];
    $seen = [];
    $catalog = [];
    foreach ($cards as $card) {
      if (!is_array($card)) continue;
      $c = help_node_card($card);
      if (!$c || isset($seen[$c['section']])) continue;
      $seen[$c['section']] = true;
      $ins->execute([$bid, 0, 'fle-nodes', 'fle-nodes', 'en', 'Nodi dei flow', $c['section'], '', '', $c['body']]);
      $n++; $nodes++;
      $catalog[] = [$c['section'], $card];
    }
    // copia strutturata per il server MCP (api/mcp.php, _doc/arch-mcp.md §6.3): si rifà tutta
    if ($catalog) help_save_node_catalog($pdo, $catalog);
    $pdo->prepare("UPDATE ai_help_builds SET pages = ?, chunks = ? WHERE build_id = ?")->execute([$pages, $n, $bid]);
    log_activity('ai:help_prepare', 'ai_help', $bid, $H['embed_model'], ['pages' => $pages, 'nodes' => $nodes, 'chunks' => $n]);
    ai_json_ok(['build_id' => $bid, 'pages' => $pages, 'nodes' => $nodes, 'chunks' => $n]);
  }

  case 'step': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
    $bid = (int)($in['build_id'] ?? 0);
    $st = $pdo->prepare("SELECT * FROM ai_help_builds WHERE build_id = ? AND status = 'building'");
    $st->execute([$bid]);
    $b = $st->fetch(PDO::FETCH_ASSOC);
    if (!$b) ai_json_err(t('ai.err.not_found'), 404);
    @set_time_limit(240);
    $st = $pdo->prepare("SELECT chunk_id, page_title, section, body FROM ai_help_chunks
                         WHERE build_id = ? AND embedding IS NULL ORDER BY chunk_id LIMIT " . max(1, min(128, (int)$H['batch'])));
    $st->execute([$bid]);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    // gruppo limitato anche per lunghezza del testo: le schede dei nodi possono essere lunghe e un gruppo
    // di sole schede lunghe durerebbe molto più degli altri (contatore fermo). Almeno un passo per volta.
    $texts = []; $chars = 0;
    foreach ($rows as $i => $r) {
      $txt = help_embed_text($r);
      if ($i > 0 && $chars + mb_strlen($txt) > HELP_EMBED_CHARS) { $rows = array_slice($rows, 0, $i); break; }
      $texts[] = $txt; $chars += mb_strlen($txt);
    }
    $msEmbed = 0; $msWrite = 0;
    if ($rows) {
      $t0 = hrtime(true);
      $vecs = help_embed($pdo, $cfg, $uid, (string)$b['embed_model'], $texts, 200.0);
      $t1 = hrtime(true);
      $up = $pdo->prepare("UPDATE ai_help_chunks SET embedding = ? WHERE chunk_id = ?");
      foreach ($rows as $i => $r) {
        $up->bindValue(1, hv_pack($vecs[$i]), PDO::PARAM_LOB);
        $up->bindValue(2, (int)$r['chunk_id'], PDO::PARAM_INT);
        $up->execute();
      }
      if (!$b['dims']) $pdo->prepare("UPDATE ai_help_builds SET dims = ? WHERE build_id = ?")->execute([count($vecs[0]), $bid]);
      $msEmbed = (int)(($t1 - $t0) / 1e6);
      $msWrite = (int)((hrtime(true) - $t1) / 1e6);
    }
    $st = $pdo->prepare("SELECT COUNT(*) FROM ai_help_chunks WHERE build_id = ? AND embedding IS NULL");
    $st->execute([$bid]);
    $remaining = (int)$st->fetchColumn();
    // a remaining = 0 l'indice NON è ancora in uso: lo mette in uso action=finish (fase a parte, col suo tempo)
    ai_json_ok(['build_id' => $bid, 'done' => count($rows), 'chars' => $chars, 'remaining' => $remaining,
                'total' => (int)$b['chunks'], 'ms_embed' => $msEmbed, 'ms_write' => $msWrite]);
  }

  case 'finish': {
    // indice nuovo completo → in uso; il precedente si cancella (passi con i loro vettori: può durare)
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
    $bid = (int)($in['build_id'] ?? 0);
    $st = $pdo->prepare("SELECT * FROM ai_help_builds WHERE build_id = ? AND status = 'building'");
    $st->execute([$bid]);
    if (!$st->fetch(PDO::FETCH_ASSOC)) ai_json_err(t('ai.err.not_found'), 404);
    $st = $pdo->prepare("SELECT COUNT(*) FROM ai_help_chunks WHERE build_id = ? AND embedding IS NULL");
    $st->execute([$bid]);
    if ((int)$st->fetchColumn() > 0) ai_json_err(t('ai.err.not_found'), 409);
    @set_time_limit(240);
    $t0 = hrtime(true);
    $pdo->prepare("UPDATE ai_help_builds SET status = 'ready', finished_at = NOW() WHERE build_id = ?")->execute([$bid]);
    $old = $pdo->prepare("SELECT build_id FROM ai_help_builds WHERE status = 'ready' AND build_id <> ?");
    $old->execute([$bid]);
    $deleted = 0;
    foreach ($old->fetchAll(PDO::FETCH_COLUMN) as $o) {
      $pdo->prepare("UPDATE ai_help_builds SET status = 'replaced' WHERE build_id = ?")->execute([(int)$o]);
      $del = $pdo->prepare("DELETE FROM ai_help_chunks WHERE build_id = ?");
      $del->execute([(int)$o]);
      $deleted += $del->rowCount();
    }
    ai_json_ok(['build_id' => $bid, 'deleted' => $deleted, 'ms' => (int)((hrtime(true) - $t0) / 1e6)]);
  }

  case 'retrieve': {
    // solo i passi più vicini, senza far scrivere una risposta (strumento help_search di api/mcp.php)
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $q = trim((string)($in['question'] ?? ''));
    if ($q === '' || mb_strlen($q) > 2000) ai_json_err(t('ai.err.bad_question'));
    $b = help_ready_build($pdo);
    if (!$b) ai_json_err(t('ai.err.no_index'), 409);
    @set_time_limit(90);
    $k = (int)($in['k'] ?? $H['top_k']);
    $out = [];
    foreach (help_retrieve($pdo, $cfg, $uid, $H, $b, $q, $k) as $i => $r) {
      $out[] = ['n' => $i + 1, 'title' => $r['page_title'], 'section' => $r['section'], 'page_key' => $r['page_key'],
                'lang' => $r['lang'], 'url' => $r['url'], 'score' => round($r['score'], 3), 'text' => $r['body']];
    }
    ai_json_ok(['passages' => $out]);
  }

  case 'ask': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $q = trim((string)($in['question'] ?? ''));
    if ($q === '' || mb_strlen($q) > 2000) ai_json_err(t('ai.err.bad_question'));
    $model = trim((string)($in['model'] ?? '')) ?: (string)$H['chat_model'];
    if ($model === '') ai_json_err(t('ai.err.bad_model', ['model' => '']));
    $b = help_ready_build($pdo);
    if (!$b) ai_json_err(t('ai.err.no_index'), 409);
    @set_time_limit(90);

    $top = help_retrieve($pdo, $cfg, $uid, $H, $b, $q, (int)$H['top_k']);

    // 3. domanda + passi → lavoro di chat; la risposta arriva in streaming
    $ctx = [];
    $sources = [];
    foreach ($top as $i => $r) {
      $n = $i + 1;
      $ctx[] = "[$n] " . $r['page_title'] . ($r['section'] !== '' ? ' — ' . $r['section'] : '') . "\n" . $r['body'];
      $sources[] = ['n' => $n, 'title' => $r['page_title'], 'section' => $r['section'], 'file' => $r['file'],
                    'page_key' => $r['page_key'], 'lang' => $r['lang'], 'url' => $r['url'], 'score' => round($r['score'], 3)];
    }
    $system = 'You are the help assistant of the ReseArch platform. Answer ONLY using the numbered help passages provided. '
            . 'If they do not contain the answer, say so plainly and suggest the guide that seems closest. '
            . 'Answer in the language of the question, concisely, with short steps when useful. '
            . 'Write the WHOLE answer in that one language: never switch language mid-answer and never use words or '
            . 'characters of other languages or scripts (the passages may be in another language: translate them). '
            . 'Keep names of menu items, buttons and nodes exactly as written in the passages. '
            . 'Cite the passages you use as [1], [2]… Do not invent menu items, buttons or node names. '
            . 'Passages titled "Nodi dei flow" are cards of flow nodes, with their inputs and outputs and the type of each port. '
            . 'An output can be linked to an input when: either type is "any"; or the two types are equal (ignoring case); '
            . 'or both are "event"; or the types are comma separated lists sharing one type. Otherwise the editor refuses the link '
            . '(for example "number" to "string"). Each input accepts one link only; one output can feed many inputs. '
            . 'Judge a link only from the cards of both nodes: if a card is missing, say so.';
    $user = "Help passages:\n\n" . implode("\n\n", $ctx) . "\n\nQuestion: " . $q;
    $job = ai_submit_job($pdo, $cfg, $uid, 'realtime', 'chat', $model, [
      'messages' => [['role' => 'system', 'content' => $system], ['role' => 'user', 'content' => $user]],
      'think'    => false,
      'options'  => ['temperature' => 0.2, 'num_ctx' => (int)$H['num_ctx']],
    ]);
    log_activity('ai:help_ask', 'ai_job', $job, $model);
    ai_json_ok(['job_id' => $job, 'sources' => $sources]);
  }
}
ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
