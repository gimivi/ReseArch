// app/FLE_sub_modules/FLE-error-nodes.mjs
// Gestione degli errori nei flow (2026-10-04).
//
//   Flow/Error Info — trasforma l'evento della porta 'error' di un nodo (porta del fork
//                     LiteGraph, patch 3: tasto destro sul nodo → Show error) in dati
//                     collegabili: messaggio, titolo e tipo del nodo, ora.
//
//   Flow/Retry      — conta i tentativi dopo un errore: al più "max", poi si arrende (2026-12-21)
//
// L'evento 'error' porta con sé { message, node, title, type, time } come parametro
// (LGraphNode.prototype.triggerError, lib/litegraph/PATCHES.md §3).
// Regole dei nodi: _doc/guide-fle-regole-nodi.md

export function registerErrorNodes(LG) {
    if (!LG) return;

    function ErrorInfo() {
        this.addInput('trigger',  LG.ACTION);
        this.addOutput('done',    LG.EVENT);
        this.addOutput('message', 'string');
        this.addOutput('title',   'string');
        this.addOutput('type',    'string');
        this.addOutput('time',    'number');
        this.addOutput('info',    'object');
        this._last = '';
        this.color   = '#1f2937';   // famiglia Instradamento
        this.bgcolor = '#374151';
        this.size    = [220, 140];
    }
    ErrorInfo.title = 'Error Info';
    ErrorInfo.desc  = 'Receives the "error" event of a node (port shown with right click → Show error) and returns its message and origin as data';
    ErrorInfo.portHelp = {
        inputs: {
            trigger: 'event — connect to the "error" port of a node; receives its parameter { message, node, title, type, time }',
        },
        outputs: {
            done:    'event — fired after the error data has been written',
            message: 'text — reason for the error',
            title:   'text — title of the node that raised the error',
            type:    'text — node type, e.g. "Media/Image/Load"',
            time:    'number — time of the error in milliseconds (Date.now())',
            info:    'object — the full error { message, node, title, type, time } (node = id of the node in the graph)',
        },
    };
    ErrorInfo.prototype.onAction = function (action, param) {
        const e = (param && typeof param === 'object')
            ? param
            : { message: param != null ? String(param) : 'error without description', node: null, title: '', type: '', time: Date.now() };
        this.setOutputData(this.findOutputSlot('message'), e.message ?? '');
        this.setOutputData(this.findOutputSlot('title'),   e.title ?? '');
        this.setOutputData(this.findOutputSlot('type'),    e.type ?? '');
        this.setOutputData(this.findOutputSlot('time'),    e.time ?? null);
        this.setOutputData(this.findOutputSlot('info'),    e);
        this._last = `${e.title ? e.title + ': ' : ''}${e.message ?? ''}`;
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    ErrorInfo.prototype.onDrawForeground = function (ctx2d) {
        if (!this._last || this.flags.collapsed) return;
        ctx2d.save();
        ctx2d.font = '9px monospace';
        ctx2d.fillStyle = 'rgba(248,113,113,0.9)';
        ctx2d.fillText(this._last.slice(0, 40), 6, this.size[1] - 6);
        ctx2d.restore();
    };
    LG.registerNodeType('Flow/Error Info', ErrorInfo);

    // ── Flow/Retry ───────────────────────────────────────────────────────────
    // Nessuna attesa e nessuna ripetizione propria: decide solo se riprovare. Il lavoro da ripetere
    // (es. una nuova domanda al modello con l'errore) lo fa il flow collegato a "retry".
    function Retry() {
        this.addProperty('max', 2, 'number');
        this.addWidget('number', 'max', 2, v => { this.properties.max = Math.max(0, Math.round(v)); }, { min: 0, max: 20, step: 10, precision: 0, property: 'max' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('reset',   LG.ACTION);
        this.addInput('max',     'number');
        this.addOutput('retry',     LG.EVENT);
        this.addOutput('exhausted', LG.EVENT);
        this.addOutput('attempt',   'number');
        this._n = 0;
        this.color   = '#1f2937';   // famiglia Instradamento
        this.bgcolor = '#374151';
        this.size    = [200, 110];
    }
    Retry.title = 'Retry';
    Retry.desc  = 'Allows a limited number of new attempts after an error: each trigger fires "retry" until "max" is reached, then "exhausted". It does not wait and repeats nothing itself: connect to "retry" what has to be done again. Reset it at the start of every new job';
    Retry.portHelp = {
        inputs: {
            trigger: 'event — an attempt failed, e.g. the "error" port of a node or done of Flow/Error Info',
            reset:   'event — the count restarts from 0: connect it to the start of a new job',
            max:     'number — new attempts allowed; when connected it overrides the widget. 0 = none',
        },
        outputs: {
            retry:     'event — one more attempt is allowed; carries the parameter received by "trigger" (e.g. the error)',
            exhausted: 'event — no attempts left; carries the same parameter',
            attempt:   'number — new attempts made so far (1 = the first repetition), updated before the events',
        },
        properties: { max: 'new attempts allowed after the first failure; 0 = none' },
    };
    Retry.prototype._show = function (n) {
        this._n = n;
        this.setOutputData(this.findOutputSlot('attempt'), n);
        this.setDirtyCanvas(true, false);
    };
    Retry.prototype.onAction = function (action, param) {
        if (action === 'reset') { this._show(0); return; }
        const inMax = Number(this.getInputData(this.findInputSlot('max')) ?? NaN);
        const max = Number.isFinite(inMax) ? inMax : Number(this.properties.max) || 0;
        const again = this._n < max;
        if (again) this._show(this._n + 1);
        this.triggerSlot(this.findOutputSlot(again ? 'retry' : 'exhausted'), param);
    };
    Retry.prototype.onDrawForeground = function (ctx2d) {
        if (!this._n || this.flags.collapsed) return;
        ctx2d.save();
        ctx2d.font = '9px monospace';
        ctx2d.fillStyle = 'rgba(255,255,255,0.45)';
        ctx2d.fillText(`attempt ${this._n}`, 6, this.size[1] - 6);
        ctx2d.restore();
    };
    LG.registerNodeType('Flow/Retry', Retry);
}
