# Lavoratore del server AI di ReseArch

Va a prendere i lavori dalla coda di ReseArch (`api/ai_jobs.php`) con connessioni HTTPS **in
uscita**, li esegue con l'Ollama della macchina e rimanda testo parziale, risultato e misure.
Nessuna porta da aprire. Progetto: `_doc/arch-server-ai-spark.md`.

## File
- `worker.py` — il lavoratore (solo libreria standard di Python 3.9+)
- `worker.example.json` — modello di configurazione → copiarlo in `worker.json`
- `ai-worker.service` — servizio systemd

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
