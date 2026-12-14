# ReseArch Tools (Windows)

Gestore dei programmi della piattaforma ReseArch (menu **AI tools**). Tutto resta in questa cartella:
nessuna installazione nel sistema, nessuna modifica al registro di Windows, nessun diritto di amministratore.

## Primo avvio

1. Estrarre lo zip in una cartella fuori da OneDrive o Google Drive (per esempio `D:\ReseArch-tools`).
2. Doppio clic su `ReseArchTools.cmd`. La prima volta scarica da python.org un Python portable nella
   sottocartella `python` (qualche minuto), poi si chiude la finestra nera.
3. Vicino all'orologio compare l'icona **RA** e si apre la finestra di gestione nel browser, alla
   sezione Impostazioni: indirizzo della piattaforma e token personale (in ReseArch: Profilo utente →
   Token per programmi).

Dal primo avvio ci sono i collegamenti **ReseArch AI Tools** (icona RA) sul Desktop e nel menu Start: per
riaprire il gestore dopo averlo chiuso basta quello (oppure di nuovo `ReseArchTools.cmd`).

## Icona vicino all'orologio

- **Apri ReseArch Tools** (anche con doppio clic): la finestra di gestione.
- **Worker attivo**: presta questa macchina (Ollama) al server AI della piattaforma; togliere la spunta per smettere
  (il gestore resta acceso). Lo stesso con Accendi / Spegni nella sezione Worker della finestra.
- **Aggiornamenti**: quanti pacchetti hanno una versione nuova (il catalogo si controlla ogni ora).
- **Impostazioni…**, **Registro**, **Esci** (ferma anche il worker).

Se l'icona non si vede, è tra quelle nascoste (freccia ^ vicino all'orologio).

## Pacchetti

Dalla finestra: **Installa** / **Aggiorna** scaricano il pacchetto, ne controllano l'impronta SHA-256 e lo
mettono in `pacchetti\<nome>`; i moduli Python che servono vanno nel Python portable del gestore. I file creati
da te nella cartella di un pacchetto (per esempio `fonti.json` o la cartella `lavoro` del lettore) restano.

**Terminale** apre un prompt nella cartella del pacchetto con il Python del gestore e il token personale già
impostato: per esempio `python lettore.py carandini --pagine 145-154 --paralleli auto`.

## ComfyUI

Con la cartella di ComfyUI indicata (Impostazioni, Macchina: quella con `main.py` e `custom_nodes`;
nella versione portable `ComfyUI_windows_portable\ComfyUI`) il gestore installa e aggiorna in
`custom_nodes` due tipi di pacchetti:

- **Ponte con ReseArch** (`research_bridge`): necessario su ogni macchina che presta ComfyUI;
- **Nodi per i flussi** (es. `ComfyUI-DA2` per `RA_Pano_DA2`): servono solo ai flussi indicati.

La cartella `published` del ponte (flussi pubblicati su questa macchina) non viene toccata. Dopo
un'installazione riavviare ComfyUI. I modelli e la versione di ComfyUI necessari a ogni flusso sono
sulla piattaforma: AI tools → Flussi ComfyUI → Requisiti.

## Worker

Servono **nome** e **token della macchina**, dati dall'amministratore della piattaforma (Impostazioni,
sezione Macchina), e Ollama acceso con i modelli da offrire. Se su questa macchina il worker era stato
installato a mano con l'attività pianificata «ReseArch AI worker», la finestra lo segnala e la toglie con un
clic: altrimenti partirebbero due worker.

## Dati

In `dati\`: `impostazioni.json` (i token sono cifrati con la protezione di Windows del tuo utente: copiati
altrove non si leggono), `stato.json` (versioni installate), `gestore.log`, `worker.log`.

La finestra di gestione risponde solo dal computer stesso (`127.0.0.1:47811`) e con una chiave che cambia a
ogni avvio.

## Aggiornare il gestore e togliere tutto

- **Aggiornare il gestore**: scaricare di nuovo «ReseArch Tools» da AI tools, chiudere il gestore (Esci) ed
  estrarre lo zip sopra questa cartella.
- **Togliere tutto**: Esci, togliere la spunta «Avvia all'accesso a Windows» (o cancellare il collegamento
  «ReseArch Tools» in `shell:startup`), poi cancellare la cartella.
