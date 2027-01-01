// app/FLE_sub_modules/FLE-model-nodes.mjs
// Dati salvati come modelli dell'oggetto del pannello (2026-12-21), utilizzabili in ogni App:
//
//   ReseArch/Model/Save   salva un dato come modello dell'utente (nuovo, o aggiorna quello aperto)
//   ReseArch/Model/Load   elenca i modelli salvati visibili all'utente e ne apre uno
//
// API: api/saved_models.php (permessi, visibilità, autori: gli stessi di ogni modello).
// "kind" distingue i dati di pagine diverse, es. "scene3d". Regole dei nodi: _doc/guide-fle-regole-nodi.md

const API = 'api/saved_models.php';
const KIND_RE = /^[A-Za-z0-9_-]{1,40}$/;

async function call(init, query = '') {
    let res;
    try { res = await fetch(API + query, { cache: 'no-store', credentials: 'same-origin', ...init }); }
    catch { throw new Error('ReseArch server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `saved models: HTTP ${res.status}`);
    return j.data;
}

function drawText(node, c, text) {
    if (!text || node.research_error || node.flags.collapsed) return;
    c.save();
    c.font = '9px monospace';
    c.fillStyle = 'rgba(255,255,255,0.45)';
    const max = Math.max(10, Math.floor((node.size[0] - 12) / 5.4));
    c.fillText(text.length > max ? text.slice(0, max - 1) + '…' : text, 6, node.size[1] - 6);
    c.restore();
}

/** Oggetto del pannello e tipo di dato, o errore. */
function target(node) {
    const objId = Number(node.graph?._appContext?.objId) || 0;
    if (!objId) throw new Error('no object: the flow must be attached to an object');
    const kind = String(node.properties.kind ?? '').trim();
    if (!KIND_RE.test(kind)) throw new Error('set "kind" (letters, digits, _ and -, up to 40)');
    return { objId, kind };
}

export function registerModelNodes(LG) {
    if (!LG) return;
    const input  = (node, n) => node.getInputData(node.findInputSlot(n));
    const output = (node, n, v) => node.setOutputData(node.findOutputSlot(n), v);

    // ── ReseArch/Model/Save ──────────────────────────────────────────────────
    function ModelSave() {
        this.addProperty('kind', '', 'string');
        this.addWidget('text', 'kind', '', v => { this.properties.kind = String(v ?? '').trim(); }, { property: 'kind' });
        this.addInput('trigger',  LG.ACTION);
        this.addInput('save_new', LG.ACTION);
        this.addInput('data',     0);
        this.addInput('name',     'string');
        this.addInput('mod_id',   0);
        this.addOutput('done',    LG.EVENT);
        this.addOutput('mod_id',  'number');
        this.addOutput('name',    'string');
        this.addOutput('created', 'boolean');
        this._status = '';
        this._busy = false;
        this.color   = '#4a3010';   // famiglia Salvataggio
        this.bgcolor = '#a16207';
        this.size    = [240, 170];
    }
    ModelSave.error_output = true;
    ModelSave.title = 'Model Save';
    ModelSave.desc  = 'Saves a value as a model of the object of this panel, owned by the user: private at first (author level), then shared from the Models window like any other model. It saves only after a click or a key of the user, never by itself';
    ModelSave.portHelp = {
        inputs: {
            trigger:  'event — saves: updates the model "mod_id" if the user can edit it, otherwise creates a new one (a copy, for a model of someone else). It must come from a command of the user (button, menu, key)',
            save_new: 'event — always creates a new model, ignoring "mod_id"',
            data:     'any value that can be written as JSON (object, array, text, number), up to 1 MB',
            name:     'text — name of the model, required (up to 190 characters)',
            mod_id:   'number (or text of a page field) — the open model, e.g. from ReseArch/Model/Load or from this node; empty = new model',
        },
        outputs: {
            done:    'event — saved',
            mod_id:  'number — the saved model',
            name:    'text — its name',
            created: 'boolean — true = a new model was created, false = the existing one was updated',
            error:   'event — empty data or name, the user cannot create models here, or the save did not come from the user. Port hidden by default: right click → Show error',
        },
        properties: { kind: 'type of the data, chosen by the author of the flow, e.g. "scene3d": Model Load finds only the models of the same kind' },
    };
    ModelSave.prototype.onAction = async function (action) {
        if (this._busy) return;   // doppio clic: un solo salvataggio
        this.clearError?.();
        try {
            // un flow aperto da un altro utente non deve creare modelli a suo nome da solo
            if (navigator.userActivation && !navigator.userActivation.isActive) throw new Error('saving must come from a command of the user (button, menu, key)');
            const { objId, kind } = target(this);
            const data = input(this, 'data'), name = String(input(this, 'name') ?? '').trim();
            if (data == null || data === '') throw new Error('nothing to save: "data" is empty');
            if (!name) throw new Error('write a name for the model');
            const text = JSON.stringify(data);
            if (text === undefined) throw new Error('"data" cannot be written as JSON');
            const modId = action === 'save_new' ? 0 : Number(input(this, 'mod_id')) || 0;
            this._busy = true;
            this._status = 'saving…';
            this.setDirtyCanvas(true, false);
            const r = await call({
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'save', obj_id: objId, kind, name, data: text, ...(modId ? { mod_id: modId } : {}) }),
            });
            this._busy = false;
            if (!this.graph) return;
            output(this, 'mod_id', r.mod_id);
            output(this, 'name', r.name);
            output(this, 'created', !!r.created);
            this._status = `${r.created ? 'created' : 'updated'} · ${r.name}`;
        } catch (err) {
            this._busy = false;
            this._status = '';
            this.triggerError?.(err);
            return;
        }
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    ModelSave.prototype.onDrawForeground = function (c) { drawText(this, c, this._status); };
    LG.registerNodeType('ReseArch/Model/Save', ModelSave);

    // ── ReseArch/Model/Load ──────────────────────────────────────────────────
    function ModelLoad() {
        this.addProperty('kind', '', 'string');
        this.addWidget('text', 'kind', '', v => { this.properties.kind = String(v ?? '').trim(); }, { property: 'kind' });
        this.addInput('trigger',  LG.ACTION);
        this.addInput('refresh',  LG.ACTION);
        this.addInput('mod_id',   0);
        this.addOutput('done',     LG.EVENT);
        this.addOutput('listed',   LG.EVENT);
        this.addOutput('list',     'array');
        this.addOutput('data',     0);
        this.addOutput('mod_id',   'number');
        this.addOutput('name',     'string');
        this.addOutput('can_edit', 'boolean');
        this._status = '';
        this._seqLoad = 0;
        this._seqList = 0;
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [240, 200];
    }
    ModelLoad.error_output = true;
    ModelLoad.title = 'Model Load';
    ModelLoad.desc  = 'Lists the models saved with Model Save on the object of this panel (only the ones the user can see) and opens one of them';
    ModelLoad.portHelp = {
        inputs: {
            trigger: 'event — opens the model "mod_id"',
            refresh: 'event — reads the list again: at the start of the flow and after a Model Save',
            mod_id:  'number (or text of a page menu filled with "list") — the model to open',
        },
        outputs: {
            done:     'event — model open: data, mod_id, name and can_edit are ready',
            listed:   'event — "list" is ready',
            list:     'array of { value, label } for HTM/DOM/Set Options: value = mod_id, label = name (and authors, for the models the user cannot edit)',
            data:     'the saved value, the same given to Model Save',
            mod_id:   'number — the open model, for the "mod_id" input of Model Save',
            name:     'text — its name',
            can_edit: 'boolean — the user can update it; false = Model Save will create a copy',
            error:    'event — no model chosen, model deleted or no longer visible, server not reachable. Port hidden by default: right click → Show error',
        },
        properties: { kind: 'type of the data, the same of Model Save' },
    };
    ModelLoad.prototype.onAction = async function (action) {
        const listing = action === 'refresh', key = listing ? '_seqList' : '_seqLoad', seq = ++this[key];
        this.clearError?.();
        try {
            const { objId, kind } = target(this);
            const q = `&obj_id=${objId}&kind=${encodeURIComponent(kind)}`;
            if (listing) {
                const rows = await call({}, '?action=list' + q);
                if (seq !== this[key]) return;
                output(this, 'list', rows.map(r => ({
                    value: String(r.mod_id),
                    label: r.can_edit || !r.authors?.length ? r.name : `${r.name} — ${r.authors.join(', ')}`,
                })));
                this._status = `${rows.length} models`;
            } else {
                const id = Number(input(this, 'mod_id')) || 0;
                if (!id) throw new Error('no model chosen');
                const r = await call({}, `?action=load${q}&mod_id=${id}`);
                if (seq !== this[key]) return;
                output(this, 'data', JSON.parse(r.data));
                output(this, 'mod_id', r.mod_id);
                output(this, 'name', r.name);
                output(this, 'can_edit', !!r.can_edit);
                this._status = `open · ${r.name}`;
            }
        } catch (err) {
            if (seq !== this[key]) return;
            this._status = '';
            this.triggerError?.(err);
            return;
        }
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot(listing ? 'listed' : 'done'));
    };
    ModelLoad.prototype.onRemoved = function () { this._seqLoad++; this._seqList++; };
    ModelLoad.prototype.onDrawForeground = function (c) { drawText(this, c, this._status); };
    LG.registerNodeType('ReseArch/Model/Load', ModelLoad);
}
