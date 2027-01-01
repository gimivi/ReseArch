// app/FLE_sub_modules/FLE-scene-nodes.mjs
// Scena 3D in JSON (2026-11-25) — nodi generici, utilizzabili in ogni App:
//
//   Params/Scene/Format    schema e istruzioni del linguaggio, per Ollama Chat (format, system)
//   Params/Scene/Read      controlla la scena, dà i cursori dei parametri, applica altri valori
//   Params/Scene/Check     cerca compenetrazioni e oggetti sospesi (scene-check.mjs)
//   Params/Scene/Save 3DM  scarica la scena come .3dm (superfici NURBS) con rhino3dm, preso da un
//                          contesto (ReseArch/Context/Library List + Library)
//
// Nel pannello TJS la scena si costruisce con TJS/Scene/From JSON (TJS-flow-nodes-scene.mjs).
// Linguaggio: app/shared/scene-json.mjs, _doc/arch-scene-json.md.

import { sceneSchema, SCENE_INSTRUCTIONS, sceneParse, sceneExpand, sceneSliders, sceneSetParams, sceneText } from "../shared/scene-json.mjs";
import { sceneHasBooleans, sceneSolve } from "../shared/scene-solids.mjs";
import { sceneCheck } from "../shared/scene-check.mjs";
import { t } from "../shared/i18n.mjs";
import { sceneTo3dm } from "../shared/scene-3dm.mjs";
import { fleUseContext } from "./FLE-context-nodes.mjs";

function drawText(node, c, text) {
    if (!text || node.research_error || node.flags.collapsed) return;
    c.save();
    c.font = '9px monospace';
    c.fillStyle = 'rgba(255,255,255,0.45)';
    const max = Math.max(10, Math.floor((node.size[0] - 12) / 5.4));
    c.fillText(text.length > max ? text.slice(0, max - 1) + '…' : text, 6, node.size[1] - 6);
    c.restore();
}

export function registerSceneNodes(LG) {
    if (!LG) return;

    // ── Params/Scene/Format ──────────────────────────────────────────────────
    const schema = sceneSchema();   // uno per pagina: non cambia

    function SceneFormat() {
        this.addProperty('notes', '', 'string');
        this.addWidget('text', 'notes', '', v => { this.properties.notes = String(v ?? ''); }, { property: 'notes' });
        this.addInput('notes', 'string');
        this.addOutput('format', 'object');
        this.addOutput('instructions', 'string');
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [240, 80];
    }
    SceneFormat.title = 'Scene Format';
    SceneFormat.pure  = true;   // ricalcolato quando viene letto (lib/litegraph, patch 7)
    SceneFormat.desc  = 'Schema and instructions of the scene JSON, for a language model: "format" to the format input of Ollama Chat (the answer can only be a scene), "instructions" to its system input';
    SceneFormat.portHelp = {
        inputs: {
            notes: 'text — requests added to the instructions, e.g. "Answer with Italian names. Use the proportions of Vignola" or the text of a document; when connected it overrides the widget',
        },
        outputs: {
            format:       'object — JSON schema of the scene (always available)',
            instructions: 'text — how the scene language works, for the model, followed by the notes (always available)',
        },
        properties: { notes: 'requests added to the instructions; empty = none' },
    };
    SceneFormat.prototype.onExecute = function () {
        const inNotes = this.getInputData(this.findInputSlot('notes'));
        const notes = String(inNotes ?? this.properties.notes ?? '').trim();
        this.setOutputData(this.findOutputSlot('format'), schema);
        this.setOutputData(this.findOutputSlot('instructions'), notes ? `${SCENE_INSTRUCTIONS}\n\nREQUESTS:\n${notes}` : SCENE_INSTRUCTIONS);
    };
    LG.registerNodeType('Params/Scene/Format', SceneFormat);

    // ── Params/Scene/Read ────────────────────────────────────────────────────
    function SceneRead() {
        this.addInput('trigger', LG.ACTION);
        this.addInput('scene',   0);
        this.addInput('values',  'object');
        this.addInput('reset',   LG.ACTION);
        this.addOutput('done',    LG.EVENT);
        this.addOutput('scene',   'object');
        this.addOutput('text',    'string');
        this.addOutput('sliders', 'array');
        this.addOutput('name',    'string');
        this.addOutput('count',   'number');
        this._status = '';
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [230, 150];
    }
    SceneRead.error_output = true;
    SceneRead.title = 'Scene Read';
    SceneRead.desc  = 'Reads and checks a scene described in JSON without building it: gives the list of its parameters, ready for sliders, and can give other values to them. Works in every app; to build the scene in a TJS panel use TJS/Scene/From JSON';
    SceneRead.portHelp = {
        inputs: {
            trigger: 'event — reads and checks the scene',
            scene:   'text or object — the scene JSON, e.g. "response" or "data" of Ollama Chat, the text of a field, the payload of an App Bus Receiver',
            values:  'object { name: number } — values to give to the parameters, e.g. "values" of HTM/DOM/Slider List; names not declared in the scene are ignored, empty = the scene as it is',
            reset:   'event — forgets the scene: the outputs become empty and a check in progress is dropped. Use it when a new work starts, so the previous scene cannot come back',
        },
        outputs: {
            done:    'event — the scene is valid, the outputs are ready',
            scene:   'object — the scene, with the values applied: for an App Bus Emitter, TJS/Scene/From JSON, Save 3DM',
            text:    'text — the same scene as readable JSON, e.g. for a text field of the page',
            sliders: 'array of { name, label, value, min, max, step } — the parameters written as numbers, with limits proposed from their value; the ones calculated from others are not listed: they follow. For HTM/DOM/Slider List',
            name:    'text — name of the scene',
            count:   'number — objects of the scene, repetitions included',
            error:   'event — not valid JSON, or a scene with errors: the message lists them and the outputs keep the previous scene. Port hidden by default: right click → Show error',
        },
    };
    SceneRead.prototype.onAction = async function (action) {
        const seq = this._seq = (this._seq ?? 0) + 1;
        this.clearError?.();
        if (action === 'reset') {
            for (const [n, v] of [['scene', null], ['text', ''], ['sliders', []], ['name', ''], ['count', 0]]) this.setOutputData(this.findOutputSlot(n), v);
            this._status = '';
            this.setDirtyCanvas(true, false);
            return;
        }
        const inp = (n) => this.getInputData(this.findInputSlot(n));
        const raw = inp('scene'), values = inp('values');
        let scene, full;
        try {
            if (raw == null || raw === '') throw new Error('empty scene');
            const { objId, sourceApp, ...own } = sceneParse(raw);   // senza i campi aggiunti dal bus
            scene = sceneSetParams(own, values && typeof values === 'object' ? values : null);
            full = sceneExpand(scene);
            // una booleana senza risultato è un errore della scena: si calcola qui (il pannello TJS riusa il risultato)
            if (sceneHasBooleans(full)) { await sceneSolve(full); if (seq !== this._seq) return; }
        } catch (err) {
            if (seq !== this._seq) return;
            this._status = '';
            this.triggerError?.(err);
            return;
        }
        const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
        out('scene', scene);
        out('text', sceneText(scene));
        out('sliders', sceneSliders(scene));
        out('name', full.name);
        out('count', full.count);
        this._status = `${full.name} · ${full.count} objects`;
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    SceneRead.prototype.onRemoved = function () { this._seq = (this._seq ?? 0) + 1; };
    SceneRead.prototype.onDrawForeground = function (c) { drawText(this, c, this._status); };
    LG.registerNodeType('Params/Scene/Read', SceneRead);

    // ── Params/Scene/Check ───────────────────────────────────────────────────
    function SceneCheck() {
        this.addProperty('delay', 0, 'number');
        this.addWidget('number', 'delay (ms)', 0, v => { this.properties.delay = Math.max(0, Math.round(v)); }, { min: 0, max: 5000, step: 1000, precision: 0, property: 'delay' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('scene',   0);
        this.addOutput('done',     LG.EVENT);
        this.addOutput('count',    'number');
        this.addOutput('report',   'string');
        this.addOutput('problems', 'array');
        this._status = '';
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [230, 130];
    }
    SceneCheck.error_output = true;
    SceneCheck.title = 'Scene Check';
    SceneCheck.desc  = 'Checks the geometry of a scene described in JSON: solids that enter one another, objects that rest on nothing, boolean cuts that remove nothing or stay hidden inside. The scene is not changed: some cases may be wanted (a suspended object, two walls crossing). Lines and free meshes count as supports but are not judged';
    SceneCheck.portHelp = {
        inputs: {
            trigger: 'event — checks the scene',
            scene:   'text or object — the scene JSON, e.g. "scene" of Scene Read',
        },
        outputs: {
            done:     'event — check finished, also when nothing was found',
            count:    'number — kinds of problem found, 0 = none (the copies of a repetition count once)',
            report:   'text — the problems, one per line, in the language of the interface: to show them, or to ask a language model to correct them. Empty = none',
            problems: 'array of { type: "overlap" | "floating" | "useless" | "hidden", a, b, below, times, depth, gap, … } — the same list as data, in metres',
            error:    'event — not a valid scene. Port hidden by default: right click → Show error',
        },
        properties: { delay: 'milliseconds to wait before checking: triggers closer than this become one, with the last scene. Use about 400 with sliders; 0 = immediate' },
    };
    const MAX_LINES = 12;
    function checkReport({ problems, complete }) {
        const lines = problems.slice(0, MAX_LINES).map(p => {
            const key = p.type === 'useless' || p.type === 'hidden' ? p.type : p.type === 'floating' ? (p.beside ? 'beside' : p.below ? 'floating' : 'floating_ground') : p.copies ? 'copies' : 'overlap';
            const r = p.beside ?? p;   // intervalli da confrontare lungo un asse
            const own = r.axis ? { axis: r.axis.toUpperCase(), a0: r.aRange[0], a1: r.aRange[1], b0: r.bRange[0], b1: r.bRange[1], beside: r.name } : {};
            const text = {
                overlap: () => t('app.scene.check.overlap', { ...p, ...own }),
                hidden: () => t('app.scene.check.hidden', p),
                useless: () => t('app.scene.check.useless', p),
                copies: () => t('app.scene.check.copies', { ...p, ...own }),
                beside: () => t('app.scene.check.beside', { ...p, ...own }),
                floating: () => t('app.scene.check.floating', p),
                floating_ground: () => t('app.scene.check.floating_ground', p),
            }[key]();
            return '• ' + text + (p.times > 1 && key !== 'copies' ? ' ' + t('app.scene.check.times', { times: p.times }) : '');
        });
        if (problems.length > MAX_LINES) lines.push(t('app.scene.check.more', { count: problems.length - MAX_LINES }));
        if (!complete) lines.push(t('app.scene.check.partial'));
        return lines.join('\n');
    }
    SceneCheck.prototype._run = function () {
        this._timer = null;
        const raw = this.getInputData(this.findInputSlot('scene'));
        let res;
        try {
            if (raw == null || raw === '') throw new Error('empty scene');
            res = sceneCheck(raw);
        } catch (err) {
            this._status = '';
            this.triggerError?.(err);
            return;
        }
        const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
        out('count', res.problems.length);
        out('report', checkReport(res));
        out('problems', res.problems);
        this._status = `${res.problems.length} problems · ${res.objects} objects${res.complete ? '' : ' · partial'}`;
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    SceneCheck.prototype.onAction = function () {
        this.clearError?.();
        clearTimeout(this._timer);
        const ms = Number(this.properties.delay) || 0;
        if (ms > 0) this._timer = setTimeout(() => this._run(), ms); else this._run();
    };
    SceneCheck.prototype.onRemoved = function () { clearTimeout(this._timer); };
    SceneCheck.prototype.onDrawForeground = function (c) { drawText(this, c, this._status); };
    LG.registerNodeType('Params/Scene/Check', SceneCheck);

    // ── Params/Scene/Save 3DM ────────────────────────────────────────────────
    function SceneSave3DM() {
        this.addProperty('context',  'rhino3dm', 'string');
        this.addProperty('filename', '',         'string');
        this.addWidget('text', 'context',   'rhino3dm', v => { this.properties.context  = String(v ?? '').trim(); }, { property: 'context' });
        this.addWidget('text', 'file name', '',         v => { this.properties.filename = String(v ?? '').trim(); }, { property: 'filename' });
        this.addInput('trigger',  LG.ACTION);
        this.addInput('scene',    0);
        this.addInput('params',   'object');
        this.addInput('fileName', 'string');
        this.addOutput('done',    LG.EVENT);
        this.addOutput('count',   'number');
        this._status = '';
        this._seq = 0;
        this.color   = '#4a3010';   // famiglia Salvataggio
        this.bgcolor = '#a16207';
        this.size    = [260, 170];
    }
    SceneSave3DM.error_output = true;
    SceneSave3DM.title = 'Scene Save 3DM';
    SceneSave3DM.desc  = 'Downloads a scene described in JSON as a Rhino .3dm file: solids as NURBS surfaces, in metres, Z up, with names, colors and layers. Needs the rhino3dm library in a context (Library List → Context Library)';
    SceneSave3DM.portHelp = {
        inputs: {
            trigger:  'event — builds the file and starts the download. Better from a command (menu, button): the browser may block a download not started by the user',
            scene:    'text or object — the scene JSON, the same one given to TJS/Scene/From JSON',
            params:   'object { name: number } — values that replace the parameters of the scene; give the same ones as TJS/Scene/From JSON. Empty = the values of the scene',
            fileName: 'text — file name without extension; when connected and not empty it overrides the widget. Empty = the name of the scene',
        },
        outputs: {
            done:  'event — download started',
            count: 'number — objects written to the file',
            error: 'event — missing library, scene not valid, or objects that rhino3dm cannot build (their names are listed and no file is downloaded). Port hidden by default: right click → Show error',
        },
        properties: {
            context:  'name of the ReseArch/Context/Library node that loads rhino3dm (in the server catalog: Library List → rhino3dm)',
            filename: 'file name without extension; empty = the name of the scene',
        },
    };
    SceneSave3DM.prototype.onAction = async function () {
        const seq = ++this._seq;
        this.clearError?.();
        const inp = (n) => this.getInputData(this.findInputSlot(n));
        const scene = inp('scene'), paramsIn = inp('params'), nameIn = String(inp('fileName') ?? '').trim();
        let out;
        try {
            if (scene == null || scene === '') throw new Error('empty scene');
            if (!this.properties.context) throw new Error('set the context of the rhino3dm library');
            this._status = 'building…';
            this.setDirtyCanvas(true, false);
            const rh = await fleUseContext(this, this.properties.context);
            if (seq !== this._seq) return;
            if (!rh?.File3dm) throw new Error(`the context "${this.properties.context}" is not the rhino3dm library`);
            const full = sceneExpand(scene, paramsIn && typeof paramsIn === 'object' ? paramsIn : null);
            if (sceneHasBooleans(full)) { await sceneSolve(full); if (seq !== this._seq) return; }
            out = sceneTo3dm(rh, full);
            if (out.skipped.length) throw new Error(`objects not built: ${out.skipped.slice(0, 8).join(', ')}${out.skipped.length > 8 ? '…' : ''}`);
        } catch (err) {
            if (seq !== this._seq) return;
            this._status = '';
            this.triggerError?.(err);
            return;
        }
        const raw = (nameIn || this.properties.filename || out.name || 'scene').replace(/\.3dm$/i, '');
        const name = (raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'scene') + '.3dm';
        const url = URL.createObjectURL(new Blob([out.bytes], { type: 'model/vnd.3dm' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        this._status = `${name} · ${out.count} objects`;
        this.setDirtyCanvas(true, false);
        this.setOutputData(this.findOutputSlot('count'), out.count);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    SceneSave3DM.prototype.onRemoved = function () { this._seq++; };
    SceneSave3DM.prototype.onDrawForeground = function (c) { drawText(this, c, this._status); };
    LG.registerNodeType('Params/Scene/Save 3DM', SceneSave3DM);
}
