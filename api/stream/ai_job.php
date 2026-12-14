<?php
// =============================================================================
// api/stream/ai_job.php — risposta di un lavoro AI in streaming verso il browser
// =============================================================================
// _doc/arch-server-ai-spark.md §1. Il lavoratore scrive il testo parziale in ai_jobs ogni
// ~0,3-0,5 s (api/ai_jobs.php action=update); questo script lo rilegge e manda al browser solo
// la parte nuova, una riga JSON per evento (application/x-ndjson):
//
//   {"t":"status","status":"queued|running","worker":…,"progress":…,"message":…}
//   {"t":"think","d":"…"}      pezzo nuovo del ragionamento (modelli con thinking)
//   {"t":"text","d":"…"}       pezzo nuovo della risposta
//   {"t":"end","status":"done|error|cancelled","message":…,"result":…}
//   {"t":"reconnect","o":N,"ot":M}   tempo massimo raggiunto: riaprire con ?o=N&ot=M
//   {"t":"ping"}               ogni ~10 s senza novità
//
//   GET ?id=<job_id>[&o=<byte già ricevuti del testo>][&ot=<byte del ragionamento>]
//
// La cartella api/stream/ ha un web.config PROPRIO che toglie il buffer di IIS
// (responseBufferLimit="0"): deve contenere solo script di streaming. Il percorso di PHP scritto
// lì va aggiornato se si cambia versione di PHP dal pannello dell'hosting.
// Il testo parziale cresce soltanto (il lavoratore riscrive sempre tutto il testo): gli scarti in
// byte cadono quindi sempre fra caratteri interi.
// =============================================================================
declare(strict_types=1);

// token personale di un programma (Bearer rat_…): niente sessione, vedi ai_token_user()
if (!str_starts_with((string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''), 'Bearer rat_')
    && session_status() === PHP_SESSION_NONE) session_start();
require_once __DIR__ . '/../i18n.php';
require_once __DIR__ . '/../visibility.php';
require_once __DIR__ . '/../app_catalog.php';
require_once __DIR__ . '/../ai_common.php';

header('Cache-Control: no-cache, no-store');
header('X-Accel-Buffering: no');
header('X-Content-Type-Options: nosniff');

if (!ai_cfg()) { header('Content-Type: application/json; charset=utf-8'); ai_json_err(t('ai.err.unavailable'), 503); }
session_write_close();
require_once __DIR__ . '/../db.php';

header('Content-Type: application/json; charset=utf-8');   // per gli errori qui sotto
$uid = ai_require_user($pdo);
$id  = (int)($_GET['id'] ?? 0);
$o   = max(0, (int)($_GET['o'] ?? 0));
$ot  = max(0, (int)($_GET['ot'] ?? 0));

$st = $pdo->prepare("SELECT status, progress, message, worker, partial, partial_think, result
                     FROM ai_jobs WHERE job_id = ? AND user_id = ?");
$st->execute([$id, $uid]);
if (!$st->fetch(PDO::FETCH_ASSOC)) ai_json_err(t('ai.err.not_found'), 404);

// ── da qui in poi: flusso ────────────────────────────────────────────────────
@ini_set('zlib.output_compression', '0');
@ini_set('output_buffering', '0');
@ini_set('implicit_flush', '1');
if (function_exists('apache_setenv')) { @apache_setenv('no-gzip', '1'); }
while (ob_get_level() > 0) { @ob_end_flush(); }
header('Content-Type: application/x-ndjson; charset=utf-8');
header('Content-Encoding: identity');

const STREAM_MAX_S  = 240;     // sotto i 300 s dell'hosting: poi il browser riapre con gli scarti
const STREAM_TICK_U = 250000;  // un controllo ogni 0,25 s
const STREAM_PING_S = 10;

@set_time_limit(STREAM_MAX_S + 30);
ignore_user_abort(false);

function sj_send(array $ev): void {
  echo json_encode($ev, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
  @flush();
}

$t0 = microtime(true);
$lastSend = $t0;
$lastStatus = '';
for (;;) {
  $st->execute([$id, $uid]);
  $j = $st->fetch(PDO::FETCH_ASSOC);
  if (!$j) { sj_send(['t' => 'end', 'status' => 'error', 'message' => t('ai.err.not_found')]); break; }

  $sig = $j['status'] . '|' . $j['progress'] . '|' . $j['message'] . '|' . $j['worker'];
  if ($sig !== $lastStatus && !in_array($j['status'], AI_FINAL, true)) {
    sj_send(['t' => 'status', 'status' => $j['status'], 'worker' => $j['worker'],
             'progress' => (int)$j['progress'], 'message' => $j['message']]);
    $lastStatus = $sig; $lastSend = microtime(true);
  }
  $think = (string)($j['partial_think'] ?? '');
  if (strlen($think) > $ot) { sj_send(['t' => 'think', 'd' => substr($think, $ot)]); $ot = strlen($think); $lastSend = microtime(true); }
  $text = (string)($j['partial'] ?? '');
  if (strlen($text) > $o)   { sj_send(['t' => 'text',  'd' => substr($text, $o)]);   $o = strlen($text);   $lastSend = microtime(true); }

  if (in_array($j['status'], AI_FINAL, true)) {
    sj_send(['t' => 'end', 'status' => $j['status'], 'message' => $j['message'],
             'result' => $j['result'] !== null ? json_decode((string)$j['result'], true) : null]);
    break;
  }
  $now = microtime(true);
  if ($now - $t0 >= STREAM_MAX_S) { sj_send(['t' => 'reconnect', 'o' => $o, 'ot' => $ot]); break; }
  if ($now - $lastSend >= STREAM_PING_S) { sj_send(['t' => 'ping']); $lastSend = $now; }
  if (connection_aborted()) break;
  usleep(STREAM_TICK_U);
}
