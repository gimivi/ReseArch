// TJS_sub_modules/TJS-flow-nodes-panorama.mjs
//
// Nodi FLE per misurare sulle panoramiche sferiche con la mappa delle distanze (2026-10-19),
// senza mesh: EXR di MoGe / DA2 da ComfyUI (ReseArch Depth Output → nodo ComfyUI Run, kind "depth").
//
//   TJS/Panorama/Mark         marca la sfera come panorama (in: sfera, out: sfera marcata), da mettere
//                             dopo TJS/Geometry/SphereGeometry; le sfere di loadPSH sono già marcate
//   TJS/Panorama/Set Depth    associa la mappa (URL dell'EXR) alla sfera marcata, con la scala:
//                             da lì Collima e Misura sulla sfera danno punti 3D
//   (2026-12-08) Depth Point e Depth Scale sono diventati generali: Tools/Survey/Depth Point e
//   Tools/Survey/Depth Scale (FLE-survey-nodes.mjs), uguali per TJS e PSG; qui resta l'adattatore TJS.
//
// Calcoli in TJS-pano-depth.mjs. Registrati da registerTJSFlowNodes() (TJS-flow-nodes.mjs).

import {
    tjsLoadDepthMap, tjsFindPanorama, tjsIsPanorama, tjsMarkPanorama, tjsDepthPoint, tjsDepthScaleFromPair,
    tjsSetPanoramaDepth, tjsGetPanoramaDepth,
} from './TJS-pano-depth.mjs';
import { registerDepthAdapter } from '../shared/survey-depth.mjs';

export function registerTJSPanoramaNodes() {
    const LG = window.LiteGraph;
    if (!LG) return;
    if (window._TJS_PANORAMA_NODES_REGISTERED) return;
    window._TJS_PANORAMA_NODES_REGISTERED = true;

    const ACTION = LG.ACTION ?? -1;
    const EVENT  = LG.EVENT  ?? -1;

    // Tassonomia colori (_doc/module-fle-architettura.md §10): Set / Calcolo
    const SETCOLOR  = '#2a1a4a', SETBGCOLOR  = '#4a1d96';
    const CALCCOLOR = '#1e3a5f', CALCBGCOLOR = '#1e40af';

    const ctxOf = (node) => node.graph?._appContext ?? null;
    const num   = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

    // uv da {u,v} (nodi TJS) o da {x,y} (THREE.Vector2)
    // URL dell'EXR: testo, oppure messaggio App Bus non filtrato ({ value, objId, … } se il Receiver
    // ha "fields" vuoto) o oggetto con url. '' se non c'è un testo utilizzabile.
    const urlOf = (v) => {
        if (v == null) return '';
        if (typeof v === 'string') return v.trim();
        if (typeof v === 'object') {
            const s = v.value ?? v.url ?? v.model_url ?? '';
            return typeof s === 'string' ? s.trim() : '';
        }
        return '';
    };

    const uvOf = (v) => {
        if (!v || typeof v !== 'object') return null;
        const u = Number(v.u ?? v.x), w = Number(v.v ?? v.y);
        return Number.isFinite(u) && Number.isFinite(w) ? { u, v: w } : null;
    };

    // Sfera MARCATA: ingresso object (la sfera o un suo antenato/discendente) → nome → ultimo punto
    // colpito → prima marcata della scena
    function sphereOf(node, input, name) {
        const ctx = ctxOf(node);
        const root = ctx?.modelsRoot ?? ctx?.scene ?? null;
        if (input?.isObject3D) return tjsFindPanorama(input);
        if (name && root) {
            let byName = null;
            root.traverse((o) => { if (!byName && o.name === name) byName = o; });
            if (byName) return tjsFindPanorama(byName);
        }
        const uuid = ctx?.lastHit?.sceneObject?.uuid;
        if (uuid && ctx?.scene) {
            const o = ctx.scene.getObjectByProperty('uuid', uuid);
            if (tjsIsPanorama(o)) return o;
        }
        return tjsFindPanorama(null, root);
    }

    // Mappa: URL in ingresso (o proprietà) → quella associata alla sfera
    async function mapOf(sphere, url) {
        if (url) return tjsLoadDepthMap(url);
        const info = tjsGetPanoramaDepth(sphere);
        if (!info?.url) return null;
        return info.map ?? (await tjsLoadDepthMap(info.url));
    }

    const v3 = (p) => (p ? { x: p.x, y: p.y, z: p.z } : null);

    // ─── TJS/Panorama/Mark ───────────────────────────────────────────────────
    function TJSPanoramaMark() {
        this.addProperty('panorama', true, 'boolean');
        this.addWidget('toggle', 'panorama', true, v => { this.properties.panorama = !!v; }, { property: 'panorama' });
        this.addInput('trigger', ACTION);
        this.addInput('sphere',  0);
        this.addOutput('done',    EVENT);
        this.addOutput('→sphere', 0);
        this.color = SETCOLOR; this.bgcolor = SETBGCOLOR;
        this.size  = [200, 80];
    }
    TJSPanoramaMark.title = 'Panorama Mark';
    TJSPanoramaMark.desc  = 'Marks a sphere as a panorama, to put on the path right after TJS/Geometry/SphereGeometry: only marked spheres take a distance map (Panorama Set Depth) and give 3D points with Pick and Measure (no snap to vertices on them). Spheres of the panorama models (loadPSH) are already marked.';
    TJSPanoramaMark.portHelp = {
        inputs: {
            trigger: 'event — marks (or unmarks) the sphere',
            sphere:  'THREE.Object3D — a mesh with SphereGeometry, or an object containing one (the first is taken)',
        },
        outputs: {
            done:      'event — fired once marked; not fired if no SphereGeometry was found',
            '→sphere': 'THREE.Object3D — the marked sphere (passthrough), to go on with material, scale, rotation, Add Object…',
        },
        properties: { panorama: 'true: marks the sphere as panorama · false: removes the mark' },
    };
    TJSPanoramaMark.prototype.onAction = function () {
        const sphere = tjsMarkPanorama(this.getInputData(1), this.properties.panorama !== false);
        if (!sphere) { console.warn('[TJS/Panorama/Mark] no SphereGeometry in the input object'); return; }
        this.setOutputData(1, sphere);
        this.triggerSlot(0);
    };
    LG.registerNodeType('TJS/Panorama/Mark', TJSPanoramaMark);

    // ─── TJS/Panorama/Set Depth ──────────────────────────────────────────────
    function TJSPanoramaSetDepth() {
        this.addProperty('name',  '', 'string');
        this.addProperty('url',   '', 'string');
        this.addProperty('scale', 1,  'number');
        this.addWidget('text',   'sphere name', '', v => { this.properties.name = String(v ?? '').trim(); }, { property: 'name' });
        this.addWidget('text',   'EXR url',     '', v => { this.properties.url = String(v ?? '').trim(); },  { property: 'url' });
        this.addWidget('number', 'scale',       1,  v => { this.properties.scale = Math.max(1e-9, num(v, 1)); }, { min: 0, step: 0.1, precision: 4, property: 'scale' });
        this.addInput('trigger', ACTION);
        this.addInput('sphere',  0);
        this.addInput('url',     'string');
        this.addInput('scale',   'number');
        this.addOutput('done',    EVENT);
        this.addOutput('→sphere', 0);
        this.addOutput('units',   'string');
        this.addOutput('source',  'string');
        this.color = SETCOLOR; this.bgcolor = SETBGCOLOR;
        this.size  = [240, 150];
    }
    TJSPanoramaSetDepth.title = 'Panorama Set Depth';
    TJSPanoramaSetDepth.desc  = 'Links a distance map (EXR from ComfyUI: ReseArch Depth Output, MoGe or DA2) to a panorama sphere. From then on Pick and Measure on that sphere give 3D points (center + direction × distance × scale) — measuring without a mesh.';
    TJSPanoramaSetDepth.portHelp = {
        inputs: {
            trigger: 'event — loads the EXR and links it to the sphere',
            sphere:  'THREE.Object3D — the panorama sphere (or its model), marked: from a panorama model (loadPSH) or by Panorama Mark. Mirrored on the geometry or with Set Scale −1, both work. Not connected: "sphere name", else the last hit sphere, else the first marked sphere in the scene',
            url:     'text — URL of the EXR (output of kind "depth" of AI/ComfyUI/Run), overrides the widget. Also an App Bus message: from an object it takes "value" (or "url"); better to write "value" in the "fields" of the Receiver',
            scale:   'number — scene meters per map unit. MoGe and DA2 panoramas give relative distances: calibrate with Panorama Depth Scale (a known distance). 1 only for a map already in meters. Overrides the widget',
        },
        outputs: {
            done:      'event — fired when the EXR is loaded and linked',
            '→sphere': 'THREE.Object3D — the sphere (passthrough)',
            units:     'text — units written in the EXR: "relative" (MoGe and DA2 panoramas) or "metric" (map already in meters)',
            source:    'text — model that produced the map ("moge", "da2")',
        },
        properties: {
            name:  'name of the sphere object, used when "sphere" is not connected',
            url:   'URL of the EXR, used when "url" is not connected',
            scale: 'scale, used when "scale" is not connected',
        },
    };
    TJSPanoramaSetDepth.prototype.onAction = function () {
        const sphere = sphereOf(this, this.getInputData(1), this.properties.name);
        const inUrl  = this.getInputData(2);
        const url    = urlOf(inUrl) || urlOf(this.properties.url);
        const scale  = num(this.getInputData(3), num(this.properties.scale, 1));
        if (!sphere) { console.warn('[TJS/Panorama/Set Depth] no marked panorama sphere found: add TJS/Panorama/Mark after the sphere'); return; }
        if (!url) {
            console.warn('[TJS/Panorama/Set Depth] EXR url missing' + (inUrl != null && typeof inUrl !== 'string'
                ? ': the "url" input received an object without a text value/url (App Bus Receiver: write "value" in "fields")' : ''));
            return;
        }
        tjsSetPanoramaDepth(sphere, { url, scale })
            .then((info) => {
                this.setOutputData(1, sphere);
                this.setOutputData(2, info.units ?? '');
                this.setOutputData(3, info.source ?? '');
                this.triggerSlot(0);
            })
            .catch((e) => console.warn('[TJS/Panorama/Set Depth]', e?.message ?? e));
    };
    LG.registerNodeType('TJS/Panorama/Set Depth', TJSPanoramaSetDepth);

    // ─── Adattatore per Tools/Survey/Depth Point e Depth Scale (2026-12-08) ──────
    // I nodi TJS/Panorama/Depth Point e Depth Scale sono diventati generali (FLE-survey-nodes.mjs):
    // qui solo come si trovano sfera, uv e mappa in TJS.
    //   point: {u,v}, oppure un punto collimato (Pick: {label, uv}); label = etichetta di un punto
    //   collimato; nessuno dei due = ultimo punto colpito. target: la sfera (Object3D) o il suo nome.
    const uvFrom = (ctx, point, label) => uvOf(point) ?? uvOf(point?.uv)
        ?? uvOf((ctx?.collimatedPoints ?? []).find(p => p.label === label)?.uv)
        ?? (label ? null : uvOf(ctx?.lastHit?.sceneObject?.uv));
    const sphereFor = (node, ctx, target, label) => {
        let input = target?.isObject3D ? target : null;
        const name = typeof target === 'string' ? target : '';
        const pc = label ? (ctx?.collimatedPoints ?? []).find(p => p.label === label) : null;
        if (!input && !name && pc?.panoDepth?.sphere && ctx?.scene) input = ctx.scene.getObjectByProperty('uuid', pc.panoDepth.sphere);
        return sphereOf(node, input, name);
    };
    registerDepthAdapter({
        id: 'TJS',
        accepts: (ctx) => !!ctx && !ctx.psg && !!(ctx.scene || ctx.modelsRoot),
        async point(node, ctx, { point, label, target, url, scale }) {
            const uv = uvFrom(ctx, point, label);
            const sphere = sphereFor(node, ctx, target, label);
            if (!uv || !sphere) return { found: false };
            const map = await mapOf(sphere, urlOf(url));
            if (!map) return { found: false };
            const info = tjsGetPanoramaDepth(sphere);
            const r = tjsDepthPoint(sphere, map, uv.u, uv.v, num(scale, info?.scale ?? 1));
            if (!r) return { found: false };
            const c = sphere.getWorldPosition(r.point.clone());
            return { found: true, point: v3(r.point), local: { x: r.point.x - c.x, y: r.point.y - c.y, z: r.point.z - c.z },
                distance: r.distance, raw: r.raw };
        },
        async scale(node, ctx, { pointA, pointB, labelA, labelB, known, target, apply }) {
            const uvA = uvFrom(ctx, pointA, labelA), uvB = uvFrom(ctx, pointB, labelB);
            const sphere = sphereFor(node, ctx, target, labelA);
            if (!uvA || !uvB || !sphere || !(known > 0)) return { found: false };
            const map = await mapOf(sphere, '');
            if (!map) return { found: false };
            const r = tjsDepthScaleFromPair(sphere, map, uvA, uvB, known);
            if (!r) return { found: false };
            if (apply) {
                const info = tjsGetPanoramaDepth(sphere);
                if (info) info.scale = r.scale;
                ctx?.pickManager?.rescaleDepthPoints?.(sphere, r.scale);
                ctx?.markDirty?.();
            }
            return { found: true, scale: r.scale, rawLength: r.rawLength };
        },
    });
}
