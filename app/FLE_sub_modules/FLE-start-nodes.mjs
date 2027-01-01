// app/FLE_sub_modules/FLE-start-nodes.mjs
// Flow/Events/OnStart (2026-10-07): evento emesso una volta all'avvio del flow.
// Flow/Events/Every (2027-01-01): evento ogni N secondi con un orologio proprio (funziona anche nei pannelli).
//
// Nei flow di un oggetto i runner chiamano onStart di ogni nodo quando il pannello è pronto
// (in TJS dopo il caricamento dei modelli); nell'editor lo chiama graph.start(). L'evento
// parte al giro successivo (setTimeout 0), quando TUTTI i nodi hanno ricevuto onStart: un
// Receiver o un nodo che si aggancia in onStart è già pronto a valle.
// Esempio: OnStart → TJS/Scene/GetTree → App Bus Emitter (retain).
// Regole dei nodi: _doc/guide-fle-regole-nodi.md

export function registerStartNodes(LG) {
    if (!LG) return;

    function OnStart() {
        this.addOutput('trigger', LG.EVENT);
        this._pending = false;
        this._timer = 0;
        this.color   = '#062a1a';   // famiglia Eventi
        this.bgcolor = '#0a4a2e';
        this.size    = [170, 30];
    }
    OnStart.title = 'On Start';
    OnStart.desc  = 'Fires an event once, when the flow starts (panel ready, dashboard flow started, editor started). Works in every context';
    OnStart.portHelp = {
        outputs: {
            trigger: 'event — once when the flow starts, after all nodes have been started; again if the flow is restarted (e.g. "Test on panel")',
        },
    };
    OnStart.prototype.onStart = function () {
        clearTimeout(this._timer);
        const g = this.graph;
        this._timer = setTimeout(() => {
            this._timer = 0;
            if (!g || this.graph !== g) return;   // nodo tolto nel frattempo
            this._pending = true;
            try { g.runStep(1); } catch (e) { console.error('[Flow/Events/OnStart] runStep:', e); }
        }, 0);
    };
    OnStart.prototype.onStop = function () { clearTimeout(this._timer); this._timer = 0; this._pending = false; };
    OnStart.prototype.onRemoved = OnStart.prototype.onStop;
    OnStart.prototype.onExecute = function () {
        if (!this._pending) return;
        this._pending = false;
        this.triggerSlot(this.findOutputSlot('trigger'));
    };
    LG.registerNodeType('Flow/Events/OnStart', OnStart);

    // ── Flow/Events/Every (2027-01-01): evento ogni N secondi, con un orologio proprio ──────────────────────
    // Time/Timer (nodo nativo di LiteGraph) conta il tempo in onExecute: scatta solo se il grafo ha il ciclo
    // continuo (editor). I pannelli lavorano a eventi (onStart a mano, nessun ciclo): lì serve questo nodo,
    // che usa setInterval da onStart a onStop (chiusura del pannello). Stesso modo di emettere di OnStart.
    function Every() {
        this.addProperty('seconds',   10,   'number');
        this.addProperty('immediate', true, 'boolean');
        this.addWidget('number', 'seconds', 10, v => { this.properties.seconds = Math.max(1, Number(v) || 10); if (this._iv) this._arm(); }, { min: 1, max: 86400, step: 10, precision: 0, property: 'seconds' });
        this.addWidget('toggle', 'immediate', true, v => { this.properties.immediate = !!v; }, { property: 'immediate' });
        this.addInput('start', LG.ACTION);
        this.addInput('stop',  LG.ACTION);
        this.addOutput('trigger', LG.EVENT);
        this.addOutput('count',   'number');
        this._iv = 0; this._t0 = 0; this._n = 0; this._pending = false;
        this.color   = '#062a1a';   // famiglia Eventi
        this.bgcolor = '#0a4a2e';
        this.size    = [190, 80];
    }
    Every.title = 'Every';
    Every.desc  = 'Fires an event every N seconds while the flow runs, with its own clock: works in every context, also in the flow of a panel (where Time/Timer does not tick, because panels have no continuous loop). Starts with the flow (the first event at once with "immediate"), stops when the panel closes or with "stop"';
    Every.portHelp = {
        inputs: {
            start: 'event — starts again (also after stop), with the first event at once if "immediate" is on',
            stop:  'event — stops the events until the next start',
        },
        outputs: {
            trigger: 'event — every "seconds" seconds (e.g. to read a state again: AI/Job/Mine, a sensor, a table)',
            count:   'number — events fired since the last start (1, 2, 3…)',
        },
        properties: {
            seconds:   'seconds between two events (minimum 1)',
            immediate: 'on = the first event at the start, without waiting; off = after the first interval',
        },
    };
    Every.prototype._fire = function () {
        const g = this.graph;
        if (!g) return;
        this._n++;
        this._pending = true;
        try { g.runStep(1); } catch (e) { console.error('[Flow/Events/Every] runStep:', e); }
    };
    Every.prototype._arm = function () {
        clearInterval(this._iv);
        this._iv = setInterval(() => this._fire(), Math.max(1, Number(this.properties.seconds) || 10) * 1000);
    };
    Every.prototype._begin = function () {
        this._halt();
        this._n = 0;
        const g = this.graph;
        this._arm();
        if (this.properties.immediate) this._t0 = setTimeout(() => { this._t0 = 0; if (this.graph === g) this._fire(); }, 0);
    };
    Every.prototype._halt = function () {
        clearInterval(this._iv); clearTimeout(this._t0);
        this._iv = 0; this._t0 = 0; this._pending = false;
    };
    Every.prototype.onStart = function () { this._begin(); };
    Every.prototype.onStop = function () { this._halt(); };
    Every.prototype.onRemoved = Every.prototype.onStop;
    Every.prototype.onAction = function (name) { if (name === 'stop') this._halt(); else this._begin(); };
    Every.prototype.onExecute = function () {
        if (!this._pending) return;
        this._pending = false;
        this.setOutputData(this.findOutputSlot('count'), this._n);
        this.triggerSlot(this.findOutputSlot('trigger'));
    };
    Every.prototype.getTitle = function () { return `Every ${this.properties.seconds} s`; };
    LG.registerNodeType('Flow/Events/Every', Every);
}
