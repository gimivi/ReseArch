# Lettura delle fonti per l'ontologia SCAENAE

Il programma legge le fonti pagina per pagina con un modello locale (Ollama), propone affermazioni con la citazione esatta,
le fa controllare da un secondo modello e prepara una pagina HTML per la revisione. Non scrive nel database.

## Installazione (pacchetto da AI tools)

1. Estrarre lo zip in una cartella (per esempio `D:\ReseArch-tools\lettore`).
2. Python 3.10 o più recente; nella cartella: `py -m pip install -r requirements.txt`.
3. Copiare `fonti.example.json` in `fonti.json` e scrivere le fonti (i percorsi dei PDF sono relativi alla cartella).
4. Token personale: in ReseArch, Profilo utente → Token per programmi; poi `setx RESEARCH_AI_TOKEN rat_…`
   e aprire un terminale nuovo (vedi «Server AI di ReseArch» più sotto).

## Uso

Dalla cartella del programma (con Ollama avviato, o con il server AI di ReseArch in `fonti.json`):

```
py lettore.py carandini                     tutte le fasi; riprende da dove si era fermato
py lettore.py carandini --pagine 140-160    solo quelle pagine stampate
py lettore.py carandini --fase pagina       rigenera solo la pagina di revisione (anche a lettura in corso)
py lettore.py carandini --rifai             rilegge le pagine già lette (dopo aver cambiato le istruzioni)
py lettore.py carandini --paralleli auto    più domande insieme (solo con il server AI di ReseArch, vedi sotto)
```

- **Avanzamento**: riga in fondo al terminale, aggiornata ogni secondo (fase, percentuale, pagina, lettura, token
  ricevuti, secondi dall'ultimo token, tempo trascorso, stima della fine). La stessa cosa in
  `lavoro\avanzamento.html`, che si ricarica da sola ogni 5 secondi e avvisa se non arrivano token da 90 secondi.
- **Interruzione**: Ctrl+C. Ogni lettura è salvata appena finita; rilanciando lo stesso comando si riprende.
- **Errori**: una lettura fallita viene ritentata 3 volte, poi saltata e ripetuta al prossimo avvio. Sono elencati
  in `lavoro\<fonte>\registro.log` e nella pagina di avanzamento.
- **Revisione**: `lavoro\revisione_<fonte>.html`. Giusta / sbagliata / dubbia, commento, proposte mancanti per pagina.
  I giudizi restano nel browser: **«Esporta giudizi»** li salva in un file JSON.

## Fasi

1. **testo**: dal PDF (studi moderni) o trascrizione dell'immagine (stampe antiche, `"testo": "immagine"`).
   Le doppie pagine sono divise; il numero stampato è riconosciuto quando c'è.
2. **lettura**: sei letture per pagina (`istruzioni\letture.json`; `"attiva": false` ne esclude una). A ogni lettura
   il modello riceve solo le voci del glossario manuale che compaiono nella pagina o vicino (al massimo 40,
   `MAX_VOCI` in `lettore.py`), con la definizione: il glossario può crescere senza rallentare la lettura.
3. **controlli**: citazione ritrovata alla lettera, citazione con salti, nomi propri assenti dal testo, doppioni uniti.
4. **verifica**: il secondo modello giudica se la citazione sostiene l'affermazione.
5. **pagina**: revisione HTML, con l'indice delle voci del glossario nelle pagine
   e la scheda «Termini nuovi»: le parole tecniche indicate dal modello, unite per forma e plurale, confrontate con
   il glossario (nuovo / contiene una voce / già presente), da segnare ed esportare in CSV per Excel.

## Glossario

Il glossario è in MySQL (tabelle `gl_*`, `_doc\Scaenae\sql\06_glossario_schema.sql` nel repository ReseArch); il
foglio Google è ritirato (2026-12-29). In `fonti.json`, `"glossario"` è un file CSV con le colonne della vista
`gl_v_foglio`, preparato da `_doc\Scaenae\tools\glossario_lettura.py` (es. `"glossario": "glossario_scaenae.csv"`):
esportare `SELECT * FROM gl_v_foglio` da phpMyAdmin in CSV e passarlo allo script, che toglie le forme che sono
anche parole comuni (`forme_omografe.txt`). Resta possibile anche il link di un Google Sheet con le stesse colonne
(scaricato a ogni avvio e copiato in `lavoro\glossario.csv`).

Colonne lette: `id`, `voce`, `varianti` (separate da `;`, lingua fra parentesi se non italiano: `châssis (fre)`),
`definizione_breve`, `classe`, `usa`. Le voci con `usa` = `no` non vanno al modello, ma servono a riconoscere i
termini già noti nella scheda «Termini nuovi» (versione 2026-12-29). `glossario_iniziale.csv` è il
`Glossario OP.xlsx` convertito, con gli stessi id dell'SQL iniziale.

## Caricamento in ReseArch

`py esporta_proposte.py <id> [--giudizi giudizi.json] [--utente N]` scrive `lavoro\<id>\proposte.sql`, da importare in
phpMyAdmin nel database dei dati (dopo `09_annotazioni_pdf.sql` e `10_proposte.sql`). Carica tutte le proposte, anche non
validate, nella tabella `bt_proposal`, ciascuna con un'annotazione nel PDF della fonte. Si può rilanciare dopo nuove
letture. Serve `"mod_id"` della fonte in `fonti.json`: il modello PDF in ReseArch, con `"highlights": "scaenae"` nel mod_spec.

## File

| File | Che cos'è | Chi lo rivede |
|---|---|---|
| `fonti.json` | fonti, modelli, opzioni | curatore |
| `istruzioni\00_comuni.md` | regole date al modello, con un esempio | curatore |
| `istruzioni\classi_relazioni.json` | definizione breve di classi e relazioni, DI LAVORO | **specialisti** |
| `istruzioni\letture.json` | le sei letture: domanda, classi e relazioni ammesse | curatore |
| `istruzioni\verifica.md`, `trascrizione.md` | istruzioni di verifica e trascrizione | curatore |
| `schema\` | forma obbligata delle risposte; da rigenerare se cambia `letture.json` | — |
| `lavoro\` | tutto ciò che il programma produce | — |

## Ollama

- Misurato sul portatile (RTX 5080 16 GB): Qwen 3.8 27B tiene 12,5 dei 17 GB nella scheda; il resto lavora dalla
  memoria del computer. Leggere il prompt richiede circa 4 secondi, scrivere la risposta 30-50 (circa 24 token/s):
  conta solo la lunghezza delle risposte. `num_ctx` 8192 invece di 16384 fa guadagnare circa il 5%.
- Durante una lettura lunga **non usare Ollama per altro**: un modello diverso o un contesto diverso costringono a
  ricaricare. Disattivare la sospensione di Windows.
- ComfyUI non serve: è fatto per catene di immagini; per il testo Ollama è la scelta giusta.

## Server AI di ReseArch (invece dell'Ollama locale)

Con la voce `"servizio"` in `fonti.json` le domande vanno nella coda del server AI di ReseArch, che le passa
alle macchine collegate (Spark, 1080 Ti). Sul computer da cui si lancia non serve Ollama, né una scheda video.

```json
"servizio": { "tipo": "research", "url": "https://www.rappresentazione.net/CARTELLA_DI_RESEARCH", "classe": "batch" }
```

- **Token**: si crea in ReseArch, pagina del profilo → «Token per programmi», e si vede una volta sola.
  Meglio non scriverlo in `fonti.json` (il file viene copiato sui server): metterlo nella variabile d'ambiente
  `RESEARCH_AI_TOKEN` (Windows: `setx RESEARCH_AI_TOKEN rat_…`, poi un terminale nuovo; Linux: `export RESEARCH_AI_TOKEN=rat_…`).
  In alternativa la voce `"token"` dentro `"servizio"`.
- I modelli di `"modelli"` devono essere offerti da una macchina della classe scelta: all'avvio il programma
  lo controlla ed elenca quelli disponibili.
- La riga di stato mostra la macchina che sta rispondendo («su gtx1080»).
- A lavoro concluso il contenuto viene tolto subito dalla coda; se la risposta si interrompe (ripetizioni,
  Ctrl+C) il lavoro viene annullato.
- Per tornare all'Ollama locale: togliere la voce, oppure `"servizio": {"tipo": "ollama", "url": "http://localhost:11434"}`.
- **Più domande insieme** (fasi lettura e verifica): `py lettore.py carandini --paralleli auto`.
  Il programma chiede al server quante domande può tenere aperte: i posti batch delle macchine accese che hanno il
  modello, entro il tuo tetto personale (fissato dall'amministratore in ReseArch). Il conto si rifà ogni minuto, così
  una macchina che si accende o si spegne durante la lettura viene vista. `--paralleli 3` chiede al più 3 domande, ma
  il tetto del server vale comunque. Senza l'opzione: una domanda alla volta.
- **Messaggi**: all'avvio le macchine accese, i loro posti e i modelli in memoria; durante la lettura le macchine che
  si accendono o si spengono, i modelli caricati e scaricati, «carico il modello…» quando una domanda va su una macchina
  che non ha il modello in memoria (la prima risposta allora tarda), i cambi del numero di domande insieme.
  Restano nel terminale, in `lavoro/<id>/registro.log` e nella pagina `lavoro/avanzamento.html` (sezione Messaggi).
- Riga di stato con più domande: `2/2 in corso: gtx1080×1, spark×1 | 38 token/s | …` (in corso / quante permesse).
- Ctrl+C annulla nella coda le domande in corso; rilanciando lo stesso comando si riprende da dove si era fermato.

## Limiti noti

- Le definizioni delle classi sono provvisorie e influenzano i risultati.
- `mode: prescribed` (trattati) e le relazioni `ESISTE`, `PARTECIPA`, `MISURA`, `ALTRO` non sono dell'ontologia:
  servono a raccogliere. `takesPlaceAt` è accettata anche verso un edificio.
- Una tecnica non si può collegare alla macchina che usa o all'effetto che produce.
- I nomi possono essere completati dal modello: il controllo segnala le parole maiuscole assenti dal testo.
