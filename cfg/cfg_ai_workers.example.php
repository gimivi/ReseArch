<?php
// cfg/cfg_ai_workers.example.php — lavoratori del server AI condiviso (_doc/arch-server-ai-spark.md)
//
// Ogni lavoratore (Spark, server 1080 Ti, …) si presenta con il suo NOME e un TOKEN segreto
// (intestazioni X-AI-Worker e Authorization: Bearer). Qui si conserva solo l'impronta SHA-256 del
// token: il token in chiaro sta soltanto nel file di configurazione del lavoratore
// (integrations/ai-worker/worker.json sulla macchina).
//
// Nuovo token:  python3 -c "import secrets,hashlib;t=secrets.token_hex(32);print(t);print(hashlib.sha256(t.encode()).hexdigest())"
//   la prima riga va in worker.json, la seconda qui.
//
// classes: classi di lavoro che il lavoratore può prendere (realtime, batch). Il lavoratore può
// dichiararne meno, non di più.
// batch_slots: quanti dei suoi posti può dare ai lavori batch (assente = tutti): sulla Spark 1, così
// un posto resta sempre agli utenti in tempo reale.

return [
    'enabled' => true,

    'workers' => [
        'spark' => ['token_sha256' => 'METTI_QUI_L_IMPRONTA_SHA256_DEL_TOKEN', 'classes' => ['realtime', 'batch'], 'batch_slots' => 1],
        'gtx1080' => ['token_sha256' => 'METTI_QUI_L_IMPRONTA_SHA256_DEL_TOKEN', 'classes' => ['batch']],
    ],

    // limiti per utente: valori predefiniti. Per persona si cambiano nei profili delle abilitazioni
    // (Abilitazioni → Profili → Server AI): vale il più alto fra i profili dell'utente.
    'max_active_per_user' => 3,             // lavori realtime queued+running insieme
    'max_batch_per_user'  => 200,           // lavori batch queued+running insieme
    'batch_parallel'      => 2,             // lavori batch in esecuzione insieme, su tutte le macchine
    'max_params_bytes'    => 4 * 1024 * 1024,
    'worker_timeout_s'    => 60,            // lavoratore considerato spento dopo questo silenzio
    'job_stale_s'         => 90,            // lavoro running senza heartbeat → di nuovo in coda
    'proc_stale_s'        => 1200,          // procedure (lavori di ore): attesa più lunga prima di rimetterle in coda (2026-12-31)
    'max_attempts'        => 2,
    'proc_retry_other'    => 1,             // procedure: un lavoro fallito torna in coda per un'altra macchina (volte; 0 = mai) (2027-01-01)
    'claim_wait_s'        => 20,            // long polling del lavoratore (0 = risposta immediata)

    // privacy: la coda trasporta i contenuti, non li conserva (_doc/arch-server-ai-spark.md §9)
    'content_retention_s' => 600,           // domanda/risposta svuotate dopo la fine del lavoro (min 60)
    'batch_content_retention_s' => 604800,  // lavori batch: contenuto tenuto 7 giorni (salvo action=forget)
    'job_retention_days'  => 8,             // righe di ai_jobs cancellate (le misure restano in ai_calls)

    // file dei lavori ComfyUI (_doc/arch-server-ai-spark.md §5): immagini di ingresso e risultati
    // 'files_dir' => 'D:/percorso/RA_AI_files',   // predefinito: cartella RA_AI_files accanto all'app
    'files_retention_days' => 7,            // risultati tenuti 7 giorni…
    'files_warn_days'      => 2,            // …con un'e-mail all'utente 2 giorni prima della scadenza
    'max_input_bytes'      => 104857600,    // immagine di ingresso (100 MB)
    'max_output_bytes'     => 2000000000,   // risultato (~2 GB, a pezzi di 8 MB; sotto 2^31 per PHP a 32 bit)

    // aiuto sulla piattaforma (api/ai_help.php, _doc/arch-server-ai-spark.md §12)
    'help' => [
        'embed_model'  => 'qwen3-embedding:4b',   // cambiandolo l'indice va ricostruito
        // istruzione davanti alla domanda: serve ai modelli Qwen3-Embedding; '' per bge-m3
        'query_prefix' => "Instruct: Given a question about the ReseArch platform, retrieve the help passages that answer it\nQuery: ",
        'chat_model'   => 'qwen4:35b-a3b',        // modello delle risposte (se il nodo non ne indica uno)
        'top_k'        => 6,                      // passi dati al modello
        'num_ctx'      => 16384,
        'batch'        => 32,                     // passi per ogni lavoro di costruzione dell'indice
    ],

    // siti da cui i worker scaricano i modelli dei flussi ComfyUI (2026-12-31); predefiniti:
    // 'model_hosts' => ['huggingface.co', 'hf.co', 'github.com', 'githubusercontent.com'],

    // modelli che servono alla piattaforma oltre a quelli dell'Assistente e delle procedure (2026-12-30):
    // AI tools → Server mostra un lucchetto e non li toglie dall'ultima macchina senza una seconda conferma
    // 'required_models' => [
    //     'qwen3.8:27b' => 'flow di lettura delle fonti (lettore.py)',
    // ],
];
