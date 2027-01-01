# Lavoratore del server AI di ReseArch

Va a prendere i lavori dalla coda di ReseArch (`api/ai_jobs.php`) con connessioni HTTPS **in
uscita**, li esegue con l'Ollama della macchina e rimanda testo parziale, risultato e misure.
Nessuna porta da aprire. Progetto: `_doc/arch-server-ai-spark.md`.

## File
- `worker.py` — il lavoratore (solo libreria standard di Python 3.9+)
- `worker.example.json` — modello di configurazione → copiarlo in `worker.json`
- `ai-worker.service` — servizio systemd
- `research-admin`, `installa-admin.sh` — facoltativi: aggiornare Ollama e riavviare ComfyUI da remoto (sotto)

## Configurazione (`worker.json`)
| Campo | Significato |
|---|---|
| `name` | nome del lavoratore, uguale alla chiave in `cfg/cfg_ai_workers.php` sul server |
| `token` | token in chiaro; sul server c'è solo la sua impronta SHA-256 |
| `research_url` | indirizzo di ReseArch (la cartella che contiene `api/`), senza `/` finale |
| `ollama` | Ollama locale |
| `classes` | `realtime` e/o `batch` (entro quelle permesse dal server) |
| `kinds` | tipi di lavoro: `chat`, `generate`, `embed` |
| `slots` | lavori contemporanei; ognuno tiene aperta una richiesta verso il server mentre aspetta |
| `models_allow` | elenco dei modelli offerti; vuoto = tutti quelli di Ollama |
| `remote` | `true` (predefinito): accetta i comandi da remoto del proprietario della macchina (AI tools → Server): aggiungere/togliere modelli di Ollama, aggiornare worker e pacchetti di ComfyUI, riavviare, leggere il registro. `false`: li rifiuta tutti |
| `comfyui_dir` | cartella di ComfyUI (quella con `custom_nodes`), per aggiornarne i pacchetti da remoto; vuota = non aggiornati |

Riavvio e aggiornamento del worker da remoto funzionano solo se qualcuno lo riavvia: il servizio systemd
(`Restart=always`, sotto) o il gestore ReseArch Tools su Windows. Il worker aspetta la fine dei lavori in
corso (al massimo 10 minuti) e poi esce. Avviato a mano, offre solo modelli e registro.

## Prova a mano
```bash
mkdir -p ~/ai-worker && cd ~/ai-worker
# copiare qui worker.py e worker.json
python3 worker.py worker.json
```
Ctrl+C per fermarlo.

## Servizio
```bash
sudo cp ai-worker.service /etc/systemd/system/      # dopo aver sostituito UTENTE
sudo systemctl daemon-reload
sudo systemctl enable --now ai-worker
journalctl -u ai-worker -f
```

## Aggiornare Ollama e riavviare ComfyUI da remoto (facoltativo, Linux)
Servono i permessi di root: la piattaforma non li prende mai da sola. Se lo vuoi, una volta, sulla macchina:
```bash
systemctl show -p User ai-worker                 # utente del worker, es. graziano
cd <cartella del worker>
sudo bash installa-admin.sh graziano             # (--comfyui-service <nome> se il servizio non si chiama comfyui)
sudo -u graziano sudo -n /usr/local/lib/research/research-admin check   # → ok
```
`installa-admin.sh` copia `research-admin` in `/usr/local/lib/research/` (di root, il worker non può modificarlo)
e scrive `/etc/sudoers.d/research-worker`, che permette all'utente del worker **solo** `research-admin check`,
`ollama-update [versione]` (installazione ufficiale da ollama.com, anche una versione precisa) e
`comfyui-restart`. Entro 5 minuti in AI tools → Server compaiono «Aggiorna Ollama» e «Riavvia ComfyUI».
Per tornare a fare tutto a mano: `sudo bash installa-admin.sh --togli`.

La piattaforma rifiuta questi comandi mentre la macchina ha lavori in corso: prima la pausa (AI tools → Server).
Su Windows lo stesso aggiornamento di Ollama lo fa ReseArch Tools (spunta «Aggiornare Ollama da remoto»).

## Modelli dei flussi ComfyUI scaricati da remoto
Con `"comfyui_dir"` impostato, «installa» di un flusso (AI tools → ComfyUI) scarica anche i modelli mancanti in
`ComfyUI/models/<cartella>/<file>`: URL dai requisiti del flusso (li scrive l'amministratore), solo https da siti
ammessi (huggingface.co, hf.co, github.com; `model_hosts` in cfg_ai_workers.php), un file alla volta, spazio controllato
prima, dimensione controllata alla fine. Per i modelli riservati di Hugging Face (licenza da accettare) mettere il
proprio token in `"hf_token"` (o nella variabile `AI_WORKER_HF_TOKEN`): si usa solo verso huggingface.co.

