// app/shared/remote-proto.mjs — protocollo comune del telecomando (cellulare ↔ pannello)
// _doc/arch-iot-dispositivi.md §13. Usato dal pannello (app/shared/remote-input.mjs) e dalla
// pagina del cellulare (js/remote-pad.mjs).
//
// Collegamento: WebRTC con due canali dati.
//   'ra'  NON ordinato e SENZA ritrasmissioni (il più veloce): movimento, puntatore. Si può fare
//         perché ogni messaggio porta lo stato intero: un pacchetto perso non conta, il successivo
//         lo sostituisce; uno arrivato in ritardo (numero s più vecchio) si scarta.
//   'rel' ordinato e affidabile (2026-12-05): menu, comandi, elenchi. Un "esegui" non va perso.
// Nessun server STUN/TURN: funziona fra dispositivi della stessa rete (candidati locali).
//
// Messaggi (JSON):
//   cellulare → pannello
//     {t:'o', s, q:[x,y,z,w], h, a, z,   stato intero del cellulare: s numero crescente;
//      v:[f,s,u,z], b, p:[4], e:[3]}      q quaternione dal dispositivo alla Terra (x est, y nord,
//                                        z in alto; null senza sensori); h bussola in gradi (null
//                                        se manca); a 1 = giroscopio attivo, 0 = in pausa;
//                                        z contatore dello "zero";
//                                        v velocità del pad da -1 a 1: avanti, destra, su, zoom
//                                        (avvicina); vale finché arrivano messaggi (vedi PAD_STOP_MS);
//                                        b pulsanti F1-F4 tenuti premuti (bit 0-3);
//                                        p quante volte è stato premuto ciascun pulsante F1-F4;
//                                        e quante volte sono stati toccati Inquadra tutto, Vista
//                                        precedente, Vista successiva
//                                        (contatori: un messaggio perso non fa perdere un tocco)
//      pm, tp:[x,y], mb, mc:[3]           puntatore: pm 1 = scheda Puntatore aperta; a vale 2
//                                        quando il giroscopio fa da laser; tp spostamento totale
//                                        del touchpad (pixel del telefono, sempre crescente come
//                                        somma); mb tasti tenuti (1 sinistro, 2 destro, 4 Shift);
//                                        mc pressioni di [sinistro, destro, doppio clic]
//     {t:'hello', src, ua}               sorgente dei sensori (abs | rel | ios), una volta al secondo
//   pannello → cellulare
//     {t:'hb', label, mode, app}         battito una volta al secondo: nome del pannello, cosa muove
//                                        (view | model; none = il pannello ha solo i menu), App
//   tutti e due
//     {t:'ping', n, ts} / {t:'pong', n, ts}   misura del ritardo (andata e ritorno)
//
// Canale 'rel' (app/shared/remote-hub.mjs ↔ js/remote-pad.mjs):
//   cellulare → pannello
//     {t:'sync'}                         chiede pannelli e menu (all'apertura)
//     {t:'target', id}                   comanda un altro pannello della pagina
//     {t:'mode', mode}                   view | model
//     {t:'menu?'}                        chiede i menu del pannello (se cambiati)
//     {t:'exec', rev, id}                esegue una voce di menu
//     {t:'echo', id}                     apre sullo schermo il menu id (null: chiude)
//     {t:'nav', key}                     up | down | enter | esc nel menu aperto sullo schermo
//     {t:'dash?'} / {t:'dash', id}       elenco delle configurazioni della dashboard / carica
//   pannello → cellulare
//     {t:'panels', current, list:[{id,label,app}]}
//     {t:'menu', rev, groups:[{id, label, items:[{id, label, icon, active, disabled, sep, sub}]}]}
//     {t:'hl', id, idx}                  voce evidenziata sullo schermo nel menu id
//     {t:'dashes', current, list:[{id,name}]}
//     {t:'done', ok, msg}                esito di un comando

export const REMOTE_API     = 'api/remote_pair.php';
export const ICE_WAIT_MS    = 2500;     // attesa massima della raccolta dei candidati locali
export const OPEN_WAIT_MS   = 15000;    // attesa massima dell'apertura del canale dopo la risposta
export const LOST_AFTER_MS  = 3000;     // nessun messaggio da tanto: collegamento "perso"
export const CHANNEL_OPTS   = { ordered: false, maxRetransmits: 0 };
export const REL_MAX        = 262144;   // canale affidabile: messaggi fino a 256 KB
export const RTC_CONFIG     = { iceServers: [] };
export const PAD_STOP_MS    = 600;      // nessun messaggio da tanto: il pad si ferma (il cellulare manda almeno ogni 250 ms)
export const PAD_BUTTONS    = ['F1', 'F2', 'F3', 'F4'];
export const PAD_COMMANDS   = ['fit', 'prev', 'next'];

/** Attende la fine della raccolta dei candidati (offerta/risposta complete, niente trickle). */
export function waitIceComplete(pc, ms = ICE_WAIT_MS) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    const timer = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

/** Attende l'apertura del canale dati; rifiuta dopo ms. */
export function waitChannelOpen(dc, ms = OPEN_WAIT_MS) {
  if (dc && dc.readyState === 'open') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    dc.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/** Messaggio JSON dal canale, o null se non valido. */
export function parseMsg(data, max = 4096) {
  if (typeof data !== 'string' || data.length > max) return null;
  try {
    const m = JSON.parse(data);
    return (m && typeof m === 'object' && typeof m.t === 'string') ? m : null;
  } catch { return null; }
}

/** Chiamata all'API dell'abbinamento: GET con params, POST con body. Restituisce data o lancia Error(msg). */
export async function remoteApi(action, { params = {}, body = null } = {}) {
  const qs = new URLSearchParams({ action, ...params }).toString();
  const init = { credentials: 'same-origin', cache: 'no-store' };
  if (body) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(body)) fd.append(k, v);
    init.method = 'POST';
    init.body = fd;
  }
  const res = await fetch(`${REMOTE_API}?${qs}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* risposta non JSON */ }
  if (!json || !json.success) {
    const err = new Error(json?.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json.data;
}
