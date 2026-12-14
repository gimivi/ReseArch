// app/shared/remote-input.mjs — collegamento WebRTC con il cellulare (lato pannello)
// _doc/arch-iot-dispositivi.md §13. Protocollo: remote-proto.mjs.
//
// Il PHP (api/remote_pair.php) serve solo per lo scambio iniziale; poi i dati viaggiano
// direttamente fra i due browser, su due canali: 'ra' veloce (movimento, puntatore) e 'rel'
// affidabile (menu, comandi). Chi usa il collegamento: app/shared/remote-hub.mjs (uno per
// pagina: abbinamento, pannello comandato, menu, finestra, etichetta).
//
//   const link = new RemoteLink();
//   link.on('orient', ({q, h, a, z, v, b, p, e, pm, tp, mb, mc, at}) => …)   // canale veloce
//   link.on('rel',    (msg) => …)                                            // canale affidabile
//   link.on('state',  (state) => …)                                          // pairing | open | lost | closed
//   link.rtt                                                                  // ritardo andata e ritorno in ms

import {
  RTC_CONFIG, CHANNEL_OPTS, LOST_AFTER_MS, REL_MAX,
  waitIceComplete, waitChannelOpen, parseMsg, remoteApi,
} from "./remote-proto.mjs";

/** Array di n numeri finiti da un messaggio (0 dove manca o non è valido). */
function _nums(a, n) {
  const out = new Array(n).fill(0);
  if (Array.isArray(a)) for (let i = 0; i < n; i++) if (Number.isFinite(a[i])) out[i] = a[i];
  return out;
}

export class RemoteLink {
  constructor() {
    this.state   = 'idle';
    this.rtt     = null;      // ms
    this.info    = {};        // {src, ua} dal messaggio hello del cellulare
    this.label   = '';
    this.mode    = '';
    this.app     = '';
    this.last    = null;      // ultimo stato ricevuto dal canale veloce
    this._ls     = { orient: new Set(), state: new Set(), rel: new Set() };
    this._pc     = null;
    this._dc     = null;
    this._rel    = null;
    this._seq    = -1;
    this._lastAt = 0;
    this._timers = [];
    this._pingN  = 0;
  }

  on(type, cb) {
    this._ls[type]?.add(cb);
    return () => this._ls[type]?.delete(cb);
  }

  _emit(type, v) {
    for (const cb of [...(this._ls[type] ?? [])]) {
      try { cb(v); } catch (e) { console.warn('[remote]', e); }
    }
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this._emit('state', s);
  }

  send(obj) {
    if (this._dc?.readyState === 'open') {
      try { this._dc.send(JSON.stringify(obj)); } catch { /* canale in chiusura */ }
    }
  }

  /** Canale affidabile. */
  sendRel(obj) {
    if (this._rel?.readyState === 'open') {
      try { this._rel.send(JSON.stringify(obj)); } catch { /* canale in chiusura */ }
    }
  }

  /**
   * Crea l'offerta WebRTC e la deposita sul server. Restituisce il codice del QR.
   * resume: codice di ripresa già noto al cellulare (dopo il ricaricamento della pagina).
   */
  async create(label, mode, resume = '') {
    this.label = label;
    this.mode  = mode;
    this._setState('pairing');
    const pc  = new RTCPeerConnection(RTC_CONFIG);
    const dc  = pc.createDataChannel('ra', CHANNEL_OPTS);
    const rel = pc.createDataChannel('rel');
    this._pc = pc;
    this._dc = dc;
    this._rel = rel;

    dc.addEventListener('close', () => this.close());
    rel.addEventListener('close', () => this.close());
    dc.addEventListener('message', (e) => this._onMessage(e.data));
    rel.addEventListener('message', (e) => this._onRel(e.data));
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close();
    });

    await pc.setLocalDescription(await pc.createOffer());
    await waitIceComplete(pc);
    const body = { offer: pc.localDescription.sdp, label, mode };
    if (resume) body.resume = resume;
    const data = await remoteApi('create', { body });
    return data.token;
  }

  /** Riceve la risposta del cellulare e attende l'apertura dei due canali. */
  async accept(answerSdp) {
    await this._pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    await Promise.all([waitChannelOpen(this._dc), waitChannelOpen(this._rel)]);
    this._onOpen();
  }

  _hb() { this.send({ t: 'hb', label: this.label, mode: this.mode, app: this.app }); }

  _onOpen() {
    this._lastAt = performance.now();
    this._setState('open');
    this._hb();
    this._timers.push(setInterval(() => this._hb(), 1000));
    this._timers.push(setInterval(() => this.send({ t: 'ping', n: ++this._pingN, ts: performance.now() }), 2000));
    this._timers.push(setInterval(() => {
      const quiet = performance.now() - this._lastAt > LOST_AFTER_MS;
      if (quiet && this.state === 'open') this._setState('lost');
    }, 500));
  }

  _alive() {
    this._lastAt = performance.now();
    if (this.state === 'lost') this._setState('open');
  }

  _onRel(data) {
    const m = parseMsg(data, REL_MAX);
    if (!m) return;
    this._alive();
    this._emit('rel', m);
  }

  _onMessage(data) {
    const m = parseMsg(data);
    if (!m) return;
    this._alive();
    switch (m.t) {
      case 'o': {
        const s = Number(m.s);
        if (!Number.isFinite(s) || s <= this._seq) return;        // arrivato in ritardo
        this._seq = s;
        const q = Array.isArray(m.q) && m.q.length === 4 && m.q.every(Number.isFinite) ? m.q : null;
        this.last = {
          q,
          h: Number.isFinite(m.h) ? m.h : null,
          a: m.a === 1 || m.a === 2 ? m.a : 0,
          z: Number.isFinite(m.z) ? m.z : 0,
          v: _nums(m.v, 4).map((x) => Math.max(-1, Math.min(1, x))),
          b: Number.isInteger(m.b) ? m.b & 15 : 0,
          p: _nums(m.p, 4),
          e: _nums(m.e, 3),
          pm: m.pm ? 1 : 0,
          tp: _nums(m.tp, 2),
          mb: Number.isInteger(m.mb) ? m.mb & 7 : 0,
          mc: _nums(m.mc, 3),
          at: this._lastAt,
        };
        this._emit('orient', this.last);
        break;
      }
      case 'hello':
        this.info = { src: String(m.src ?? ''), ua: String(m.ua ?? '').slice(0, 80) };
        break;
      case 'ping':
        this.send({ t: 'pong', n: m.n, ts: m.ts });
        break;
      case 'pong':
        if (m.n === this._pingN && Number.isFinite(m.ts)) this.rtt = Math.round(performance.now() - m.ts);
        break;
    }
  }

  /** Nome del pannello, cosa muove (view | model | none) e App: al cellulare subito. */
  setTarget(label, mode, app) {
    this.label = label;
    this.mode  = mode;
    this.app   = app;
    this._hb();
  }

  setMode(mode) {
    this.mode = mode;
    this._hb();
  }

  close() {
    if (this.state === 'closed') return;
    for (const id of this._timers) clearInterval(id);
    this._timers = [];
    try { this._dc?.close(); } catch { /* noop */ }
    try { this._rel?.close(); } catch { /* noop */ }
    try { this._pc?.close(); } catch { /* noop */ }
    this._setState('closed');
  }
}
