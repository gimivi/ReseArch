// app/PSG_sub_modules/PSG-flow-nodes.mjs
// Nodi LiteGraph per i pannelli PSG (panorami sferici, Photo Sphere Viewer) — _doc/module-psg-panorama.md.
// Leggono e comandano il pannello solo via graph._appContext (PSG-flow-runner.mjs):
//   ctx.psg          → API del pannello (makeFlowApi in model_PSG.mjs)
//   ctx.localEvents  → eventi del pannello (viewChange, pick, annotationClick, nodeChange)
// Angoli in gradi: az = azimut 0–360 (= yaw), ze = zenit (90 − pitch). Annotazioni: W3C Web Annotation.
// Per collegare altri pannelli: App Bus/Emitter e Receiver.
// Regole: _doc/guide-fle-regole-nodi.md (done primo, porte per nome, nodi a evento senza onExecute).

import { registerDepthAdapter } from "../shared/survey-depth.mjs";

// Adattatore PSG per Tools/Survey/Depth Point e Depth Scale (mappa delle distanze, psg.depth)
registerDepthAdapter({
    id: 'PSG',
    accepts: (ctx) => !!ctx?.psg,
    point: (node, ctx, o) => ctx.psg.depthPoint(o),
    scale: (node, ctx, o) => ctx.psg.depthScale(o),
});

export function registerPSGFlowNodes() {
    const LG = window.LiteGraph;
    if (!LG) { console.warn('[PSG-flow-nodes] LiteGraph non disponibile'); return; }
    if (window._PSG_FLOW_NODES_REGISTERED) return;
    window._PSG_FLOW_NODES_REGISTERED = true;

    const ACTION = LG.ACTION ?? -1;
    const EVENT  = LG.EVENT  ?? -1;

    const C_EVENT  = ['#062a1a', '#0a4a2e'];
    const C_GET    = ['#1a2a4a', '#1e3a5f'];
    const C_SET    = ['#2a1a4a', '#4a1d96'];
    const C_CREATE = ['#064e3b', '#065f46'];
    const C_DELETE = ['#3a1a1a', '#7f1d1d'];
    const paint = (node, [c, bg]) => { node.color = c; node.bgcolor = bg; };

    const CONTEXTS = 'Works in the flow of a PSG object and with "Test on panel" on a PSG panel; does nothing in dashboard flows.';
    const NO_PANEL = 'no PSG panel: this node works in the flow of a PSG object or with "Test on panel" on a PSG panel';
    const NODE_HELP = 'object — panorama of the tour {index, mod_id, name}';
    const POINT_HELP = 'object — {id, name, az, ze, x, y}: az/ze in degrees, x/y pixels of the full image';

    // ── helper ───────────────────────────────────────────────────────────────
    const psgOf  = node => node.graph?._appContext?.psg ?? null;
    const _out   = (node, name, v) => { const i = node.findOutputSlot(name); if (i >= 0) node.setOutputData(i, v); };
    const _fire  = (node, name)    => { const i = node.findOutputSlot(name); if (i >= 0) node.triggerSlot(i); };
    const _linked = (node, name)   => { const i = node.findInputSlot(name); return i >= 0 && node.inputs[i]?.link != null; };
    const _in    = (node, name)    => { const i = node.findInputSlot(name); return i >= 0 ? node.getInputData(i) : undefined; };
    const _strIn = (node, name, prop) => {
        if (_linked(node, name)) { const v = _in(node, name); return v == null ? '' : String(v); }
        return String(node.properties[prop] ?? '');
    };

    async function _run(node, fn) {
        const seq = node._seq = (node._seq || 0) + 1;
        node.clearError?.();
        const api = psgOf(node);
        if (!api) { node.triggerError?.(new Error(NO_PANEL)); return; }
        try { await fn(api, () => seq === node._seq); }
        catch (e) { if (seq === node._seq) node.triggerError?.(e); }
    }

    function addText(node, prop, def, label = prop) {
        node.addProperty(prop, def, 'string');
        node.addWidget('text', label, def, v => { node.properties[prop] = v; }, { property: prop });
    }
    function addToggle(node, prop, def, label = prop) {
        node.addProperty(prop, def, 'boolean');
        node.addWidget('toggle', label, def, v => { node.properties[prop] = v; }, { property: prop });
    }

    // ── Events ───────────────────────────────────────────────────────────────

    function wireLocal(node, eventName) {
        node._cleanup?.();
        node._cleanup = null;
        node._pending = null;
        const ctx = node.graph?._appContext;
        const bus = ctx?.localEvents;
        if (!bus) return;
        const g = node.graph;
        const handler = ev => {
            node._pending = ev.detail ?? {};
            try { g.runStep(1); } catch {}
        };
        bus.addEventListener(eventName, handler);
        node._cleanup = () => bus.removeEventListener(eventName, handler);
        ctx.signal?.addEventListener('abort', () => node._cleanup?.(), { once: true });
    }

    function makeEventNode({ type, title, desc, event, outputs, help, size, map }) {
        function N() {
            this.addOutput('trigger', EVENT);
            for (const [name, ty] of outputs) this.addOutput(name, ty);
            this._pending = null;
            this._cleanup = null;
            paint(this, C_EVENT);
            this.size = size ?? [230, 40 + 20 * (outputs.length + 1)];
        }
        N.title = title;
        N.desc = desc + ' ' + CONTEXTS;
        N.portHelp = { inputs: {}, outputs: help };
        N.prototype.onStart = function () { wireLocal(this, event); };
        N.prototype.onStop = function () { this._cleanup?.(); this._cleanup = null; };
        N.prototype.onExecute = function () {
            if (this._pending == null) return;
            const d = map ? map(this._pending) : this._pending; this._pending = null;
            for (const [name] of outputs) _out(this, name, d[name] ?? null);
            _fire(this, 'trigger');
        };
        LG.registerNodeType(type, N);
        return N;
    }

    makeEventNode({
        type: 'PSG/Events/OnViewChange', title: 'Events On View Change',
        desc: 'Fires when the view stops after a rotation or zoom (user or flow).',
        event: 'viewChange',
        outputs: [['az', 'number'], ['ze', 'number'], ['zoom', 'number'], ['fov', 'number'], ['view', 'object']],
        map: d => ({ ...d, view: d }),
        help: {
            trigger: 'event — emitted when the view stops moving',
            az: 'number — azimuth of the view centre, degrees 0–360',
            ze: 'number — zenith angle of the view centre, degrees (90 = horizon)',
            zoom: 'number — zoom level 0–100',
            fov: 'number — vertical field of view, degrees',
            view: 'object — {yaw, pitch, zoom, az, ze, fov}',
        },
    });

    makeEventNode({
        type: 'PSG/Events/OnPick', title: 'Events On Pick',
        desc: 'Fires when a point is picked in the points mode (click, tap or Space on the view centre).',
        event: 'pick',
        outputs: [['point', 'object'], ['name', 'string'], ['az', 'number'], ['ze', 'number'], ['node', 'object']],
        map: d => ({ point: { id: d.id, name: d.name, az: d.az, ze: d.ze, x: d.x ?? null, y: d.y ?? null }, name: d.name, az: d.az, ze: d.ze, node: d.node }),
        help: {
            trigger: 'event — emitted at every picked point',
            point: POINT_HELP,
            name: 'string — point name (P1, P2…)',
            az: 'number — azimuth, degrees 0–360',
            ze: 'number — zenith angle, degrees',
            node: NODE_HELP + ' — the panorama where the point was picked',
        },
        size: [230, 140],
    });

    makeEventNode({
        type: 'PSG/Events/OnAnnotationClick', title: 'Events On Annotation Click',
        desc: 'Fires when the user clicks an annotation on the panorama.',
        event: 'annotationClick',
        outputs: [['id', 'string'], ['text', 'string'], ['tags', 'array'], ['layer', 'string'], ['objId', 'number'], ['annotation', 'object']],
        help: {
            trigger: 'event — emitted at the click',
            id: 'string — annotation id (a1, a2…)',
            text: 'string — the describing text',
            tags: 'array of string — tags',
            layer: 'string — layer ("" = none)',
            objId: 'number — linked ReseArch object (obj_id), or null',
            annotation: 'object — the full W3C Web Annotation',
        },
        size: [240, 160],
    });

    makeEventNode({
        type: 'PSG/Events/OnNodeChange', title: 'Events On Node Change',
        desc: 'Fires when the virtual tour has moved to another panorama (arrow, Tour window or Tour Go).',
        event: 'nodeChange',
        outputs: [['node', 'object'], ['from', 'object']],
        help: { trigger: 'event — emitted when the new panorama is loaded', node: NODE_HELP, from: NODE_HELP + ' — the previous one' },
    });

    makeEventNode({
        type: 'PSG/Events/OnPlanHotspot', title: 'Events On Plan Hotspot',
        desc: 'Fires when the user clicks another panorama on the plan or on the map (PSG/Plan/Image, PSG/Plan/Geo); the tour then moves there.',
        event: 'planHotspot',
        outputs: [['node', 'object']],
        help: { trigger: 'event — emitted at the click', node: NODE_HELP + ' — the clicked panorama' },
    });

    // ── Nodi a evento: costruttore comune ────────────────────────────────────

    function makeAction({ type, title, desc, color = C_SET, inputs = [], outputs = [], init, size, help = {}, run, notFound = false }) {
        function N() {
            this.addInput('trigger', ACTION);
            for (const [n, ty] of inputs) this.addInput(n, ty);
            this.addOutput('done', EVENT);
            if (notFound) this.addOutput('not_found', EVENT);
            for (const [n, ty] of outputs) this.addOutput(n, ty);
            init?.call(this);
            paint(this, color);
            this.size = size ?? [220, 60 + 20 * Math.max(inputs.length, outputs.length)];
        }
        N.title = title;
        N.desc = desc + ' ' + CONTEXTS;
        N.error_output = true;
        N.portHelp = {
            inputs:  { trigger: help.trigger ?? 'event — runs the node', ...(help.inputs || {}) },
            outputs: {
                done: help.done ?? 'event — emitted after the outputs are written',
                ...(notFound ? { not_found: help.not_found ?? 'event — nothing found (no done)' } : {}),
                ...(help.outputs || {}),
                error: 'error — when there is no PSG panel or the command fails',
            },
            ...(help.properties ? { properties: help.properties } : {}),
        };
        N.prototype.onAction = function () {
            const node = this;
            _run(node, async (api, current) => {
                const r = await run.call(node, api);
                if (!current()) return;
                if (r === false) { _fire(node, 'not_found'); return; }
                if (r && typeof r === 'object' && !Array.isArray(r)) for (const [k, v] of Object.entries(r)) _out(node, k, v);
                _fire(node, 'done');
            });
        };
        LG.registerNodeType(type, N);
        return N;
    }

    // ── View ─────────────────────────────────────────────────────────────────

    makeAction({
        type: 'PSG/View/Get', title: 'View Get', color: C_GET,
        desc: 'Reads the current view of the panorama.',
        outputs: [['az', 'number'], ['ze', 'number'], ['zoom', 'number'], ['fov', 'number'], ['view', 'object']],
        size: [220, 140],
        help: { outputs: {
            az: 'number — azimuth of the view centre, degrees 0–360', ze: 'number — zenith angle, degrees',
            zoom: 'number — zoom level 0–100', fov: 'number — vertical field of view, degrees',
            view: 'object — {yaw, pitch, zoom, az, ze, fov}',
        } },
        run: api => { const v = api.getView(); return { ...v, view: v }; },
    });

    makeAction({
        type: 'PSG/View/Set', title: 'View Set',
        desc: 'Turns the view to an azimuth/zenith and zoom. Inputs not connected keep the widget value; empty widget = keep the current value.',
        inputs: [['az', 'number'], ['ze', 'number'], ['zoom', 'number']],
        init() {
            addText(this, 'az', '', 'az'); addText(this, 'ze', '', 'ze'); addText(this, 'zoom', '', 'zoom');
            addToggle(this, 'animate', true);
        },
        size: [220, 150],
        help: {
            inputs: { az: 'number — azimuth, degrees 0–360', ze: 'number — zenith angle, degrees (90 = horizon)', zoom: 'number — 0–100' },
            done: 'event — emitted when the view has arrived',
            properties: { az: 'number or empty', ze: 'number or empty', zoom: 'number or empty', animate: 'boolean — smooth movement' },
        },
        async run(api) {
            const num = n => { const s = _strIn(this, n, n).trim(); return s === '' ? undefined : Number(s); };
            await api.setView({ az: num('az'), ze: num('ze'), zoom: num('zoom') }, !!this.properties.animate);
        },
    });

    makeAction({
        type: 'PSG/View/Go To View', title: 'View Go To View', notFound: true,
        desc: 'Goes to a view of the Views window by name.',
        inputs: [['name', 'string']],
        init() { addText(this, 'name', ''); },
        size: [220, 80],
        help: { inputs: { name: 'string — view name (case-insensitive); if connected it prevails on the widget' }, not_found: 'event — no view with that name' },
        run(api) { return api.goToView(_strIn(this, 'name', 'name')); },
    });

    makeAction({
        type: 'PSG/View/List', title: 'View List', color: C_GET,
        desc: 'The saved views of the current panorama.',
        outputs: [['views', 'array']],
        help: { outputs: { views: 'array of {name, yaw, pitch, zoom}' } },
        run: api => ({ views: api.listViews() }),
    });

    // ── Point ────────────────────────────────────────────────────────────────

    makeAction({
        type: 'PSG/Point/List', title: 'Point List', color: C_GET, notFound: true,
        desc: 'The picked points of a panorama: the current one (also unsaved points) or another panorama of the tour (saved points). They are the observations of the virtual theodolites.',
        inputs: [['node', 'string']],
        outputs: [['points', 'array'], ['count', 'number']],
        init() { addText(this, 'node', ''); },
        size: [220, 100],
        help: {
            inputs: { node: 'string — mod_id, model name or index of the panorama; empty = the current one' },
            not_found: 'event — no such panorama',
            outputs: { points: 'array of ' + POINT_HELP, count: 'number' },
        },
        run(api) { const p = api.listPoints(_strIn(this, 'node', 'node')); return p ? { points: p, count: p.length } : false; },
    });

    // ── Annotation ───────────────────────────────────────────────────────────

    makeAction({
        type: 'PSG/Annotation/List', title: 'Annotation List', color: C_GET,
        desc: 'The annotations of the current panorama, optionally of one layer.',
        inputs: [['layer', 'string']],
        outputs: [['annotations', 'array'], ['count', 'number']],
        init() { addText(this, 'layer', ''); },
        size: [230, 90],
        help: {
            inputs: { layer: 'string — layer name; empty = all' },
            outputs: { annotations: 'array of W3C Web Annotation', count: 'number' },
        },
        run(api) { const a = api.listAnnotations(_strIn(this, 'layer', 'layer') || null); return { annotations: a, count: a.length }; },
    });

    makeAction({
        type: 'PSG/Annotation/Add', title: 'Annotation Add', color: C_CREATE,
        desc: 'Adds a W3C Web Annotation (same id = replaces it). Target selector: FragmentSelector "xywh=pixel:x,y,w,h" (w=h=0 for a point) or SvgSelector with <polygon>/<polyline>, in pixels of the full image. To keep it, press "Save in the model" in the Annotations window.',
        inputs: [['annotation', 'object']],
        outputs: [['id', 'string']],
        help: { inputs: { annotation: 'object — W3C Web Annotation (or its JSON string)' }, outputs: { id: 'string — id of the annotation' } },
        run(api) { return { id: api.addAnnotation(_in(this, 'annotation')) }; },
    });

    makeAction({
        type: 'PSG/Annotation/Remove', title: 'Annotation Remove', color: C_DELETE, notFound: true,
        desc: 'Removes an annotation by id.',
        inputs: [['id', 'string']],
        init() { addText(this, 'id', ''); },
        size: [220, 80],
        help: { inputs: { id: 'string — annotation id; if connected it prevails on the widget' }, not_found: 'event — no annotation with that id' },
        run(api) { return api.removeAnnotation(_strIn(this, 'id', 'id')); },
    });

    makeAction({
        type: 'PSG/Annotation/Show', title: 'Annotation Show',
        desc: 'Shows or hides the annotations of a layer.',
        inputs: [['layer', 'string'], ['visible', 'boolean']],
        init() { addText(this, 'layer', ''); addToggle(this, 'visible', true); },
        size: [220, 100],
        help: {
            inputs: { layer: 'string — layer name ("" = annotations without layer)', visible: 'boolean — if connected it prevails on the widget' },
        },
        run(api) {
            const vis = _linked(this, 'visible') ? !!_in(this, 'visible') : !!this.properties.visible;
            api.showAnnotations(_strIn(this, 'layer', 'layer'), vis);
        },
    });

    makeAction({
        type: 'PSG/Annotation/Focus', title: 'Annotation Focus', notFound: true,
        desc: 'Selects an annotation and turns the view to it.',
        inputs: [['id', 'string']],
        init() { addText(this, 'id', ''); },
        size: [220, 80],
        help: { inputs: { id: 'string — annotation id' }, not_found: 'event — no annotation with that id' },
        run(api) { return api.focusAnnotation(_strIn(this, 'id', 'id')); },
    });

    // ── Plan (pianta e mappa nel panorama) ──────────────────────────────────

    const CORNERS = ['bottom left', 'bottom right', 'top left', 'top right'];
    const POS_IMG = 'optional — not connected = positions saved with the plan editor; array of {mod_id, x, y, rotation?} — position of each panorama on the plan image, in pixels of the image; rotation (degrees) aligns the plan with the panorama';
    const POS_GEO = 'optional — not connected = positions saved with the plan editor; array of {mod_id, lon, lat, bearing?} — position of each panorama in degrees WGS84; bearing = geographic azimuth (degrees) of the panorama direction az 0';
    function addCorner(node) {
        node.addProperty('corner', 'bottom left', 'string');
        node.addWidget('combo', 'corner', 'bottom left', v => { node.properties.corner = v; }, { property: 'corner', values: CORNERS });
    }
    const planCommon = (node) => ({
        size: Number(node.properties.size) || 240, corner: node.properties.corner, open: !!node.properties.open,
        pin: node.properties.pin, pinSize: Number(node.properties.pinSize) || 35,
        coneColor: node.properties.coneColor, coneSize: Number(node.properties.coneSize) || 40,
        spotColor: node.properties.spotColor, spotSize: Number(node.properties.spotSize) || 15, spotImage: node.properties.spotImage,
        annotations: !!node.properties.annotations, annoDistance: Number(node.properties.annoDistance) || 0,
    });
    // opzioni grafiche comuni: widget per le più usate, le altre solo fra le proprietà del nodo
    function addPlanStyle(node, geo) {
        addText(node, 'pin', '', 'pin image');
        addText(node, 'spotColor', 'white', 'spot color');
        if (!geo) addText(node, 'coneColor', '#1E78E6', 'cone color');
        addToggle(node, 'annotations', false, 'annotations');
        node.addProperty('annoDistance', geo ? 20 : 60, 'number');
        node.addProperty('pinSize', 35, 'number');
        node.addProperty('spotSize', 15, 'number');
        node.addProperty('spotImage', '', 'string');
        if (!geo) node.addProperty('coneSize', 40, 'number');
    }
    const PLAN_STYLE_HELP = {
        pin: 'string — image of the current position (file in the folder of the model or URL); empty = default pin',
        pinSize: 'number — px', spotColor: 'string — colour of the spots of the other panoramas', spotSize: 'number — px',
        spotImage: 'string — image of the spots (file or URL), instead of the colour',
        annotations: 'boolean — also the point annotations, as directions from the current panorama (click = go to the annotation)',
        annoDistance: 'number — distance of the annotation spots: pixels of the plan (Plan Image) or metres (Plan Geo)',
    };

    makeAction({
        type: 'PSG/Plan/Image', title: 'Plan Image',
        desc: 'Shows a plan (image) in a corner of the panorama, with the current panorama at its centre and the other panoramas as clickable spots (click = go there). Follows the tour.',
        inputs: [['positions', 'array'], ['image', 'string']],
        init() {
            addText(this, 'image', '');
            this.addProperty('rotation', 0, 'number');
            this.addWidget('number', 'rotation', 0, v => { this.properties.rotation = v; }, { property: 'rotation', step: 10, precision: 1 });
            this.addProperty('size', 240, 'number');
            this.addWidget('number', 'size', 240, v => { this.properties.size = v; }, { property: 'size', min: 120, max: 600, step: 100, precision: 0 });
            addCorner(this);
            addToggle(this, 'open', true);
            addText(this, 'overlay', '', 'overlay image');
            addPlanStyle(this, false);
        },
        size: [250, 330],
        help: {
            inputs: { positions: POS_IMG, image: 'string — file of the plan in the folder of the model (or http(s) URL); if connected it prevails on the widget' },
            properties: { image: 'string', rotation: 'number — degrees, used when a position has no rotation', size: 'number — px', corner: 'string', open: 'boolean — open (true) or reduced to its button',
                overlay: 'string — image laid over the plan, with the same size (e.g. a compass rose, a legend); file or URL',
                coneColor: 'string — colour of the view cone', coneSize: 'number — px', ...PLAN_STYLE_HELP },
        },
        async run(api) {
            const pos = _in(this, 'positions');
            await api.planImage({ image: _strIn(this, 'image', 'image'), positions: pos, rotation: Number(this.properties.rotation) || 0,
                overlay: this.properties.overlay, ...planCommon(this) });
        },
    });

    makeAction({
        type: 'PSG/Plan/Geo', title: 'Plan Geo',
        desc: 'Shows a geographic map (Leaflet, base maps of the OLY catalog lib/map-services.json: osm, opentopomap…) in a corner of the panorama, with the view direction and the other panoramas as clickable spots. The first time it reloads the viewer (the map plugin needs Leaflet); changing base reloads it again.',
        inputs: [['positions', 'array'], ['base', 'string'], ['overlayBounds', 'array']],
        init() {
            addText(this, 'base', 'osm');
            this.addProperty('bearing', 0, 'number');
            this.addWidget('number', 'bearing', 0, v => { this.properties.bearing = v; }, { property: 'bearing', step: 10, precision: 1 });
            this.addProperty('zoom', 17, 'number');
            this.addWidget('number', 'zoom', 17, v => { this.properties.zoom = v; }, { property: 'zoom', min: 1, max: 20, step: 10, precision: 0 });
            this.addProperty('size', 260, 'number');
            this.addWidget('number', 'size', 260, v => { this.properties.size = v; }, { property: 'size', min: 120, max: 600, step: 100, precision: 0 });
            addCorner(this);
            addToggle(this, 'open', true);
            addText(this, 'overlay', '', 'overlay image');
            this.addProperty('overlayOpacity', 0.7, 'number');
            addPlanStyle(this, true);
        },
        size: [250, 330],
        help: {
            inputs: { overlayBounds: 'array — [[latSouth, lonWest], [latNorth, lonEast]] of the overlay image, degrees WGS84', positions: POS_GEO, base: 'string — id of a tile service of lib/map-services.json (e.g. "osm", "opentopomap", "esri-imagery"); several ids separated by commas = layer switcher' },
            done: 'event — emitted when the map is shown (after the viewer reload, the first time)',
            properties: { base: 'string', bearing: 'number — degrees, used when a position has no bearing', zoom: 'number — initial zoom (Leaflet)', size: 'number — px', corner: 'string', open: 'boolean',
                overlay: 'string — georeferenced image laid on the map (e.g. a historical plan): file or URL; needs overlayBounds',
                overlayOpacity: 'number — 0–1', ...PLAN_STYLE_HELP },
        },
        async run(api) {
            const pos = _in(this, 'positions');
            await api.planGeo({ base: _strIn(this, 'base', 'base') || 'osm', positions: pos, bearing: Number(this.properties.bearing) || 0,
                zoom: Number(this.properties.zoom) || 17, ...planCommon(this), size: Number(this.properties.size) || 260,
                overlay: this.properties.overlay, overlayBounds: _in(this, 'overlayBounds') ?? null, overlayOpacity: Number(this.properties.overlayOpacity) });
        },
    });

    makeAction({
        type: 'PSG/Plan/Hide', title: 'Plan Hide',
        desc: 'Hides the plan or the map shown by Plan Image / Plan Geo.',
        run(api) { api.planHide(); },
    });

    // ── Geo (panorami e direzione di vista su OLY / Google Maps, via App Bus) ──

    const toPos = (p) => (p && Number.isFinite(Number(p.lon)) && Number.isFinite(Number(p.lat)))
        ? { mod_id: p.mod_id, lon: Number(p.lon), lat: Number(p.lat), bearing: Number(p.bearing) || 0 } : null;

    makeAction({
        type: 'PSG/Tour/Geo', title: 'Tour Geo', color: C_GET,
        desc: 'The panoramas of the tour as map data, from their positions: a GeoJSON FeatureCollection for OLY (Layer Add GeoJSON) and a marker list for Google Maps (MPS Marker AddList). The current panorama has current = true.',
        inputs: [['positions', 'array']],
        outputs: [['geojson', 'object'], ['markers', 'array'], ['current', 'object']],
        size: [230, 100],
        help: {
            inputs: { positions: POS_GEO },
            outputs: {
                geojson: 'object — FeatureCollection of points; properties: name, mod_id, bearing, current',
                markers: 'array of {id, lat, lng, label, mod_id, current} — for MPS Marker AddList',
                current: 'object — {mod_id, name, lon, lat, bearing} of the current panorama, or null',
            },
        },
        run(api) {
            const pin = _in(this, 'positions');
            const pos = Array.isArray(pin) ? pin : api.savedGeoPositions();
            const nodes = api.tourNodes(), cur = api.tourCurrent();
            const items = pos.map(toPos).filter(Boolean).map(p => {
                const n = nodes.find(x => String(x.mod_id) === String(p.mod_id));
                return { ...p, name: n?.name ?? String(p.mod_id), current: String(p.mod_id) === String(cur?.mod_id) };
            });
            return {
                geojson: { type: 'FeatureCollection', features: items.map(p => ({ type: 'Feature',
                    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
                    properties: { name: p.name, mod_id: p.mod_id, bearing: p.bearing, current: p.current } })) },
                markers: items.map(p => ({ id: `psg_${p.mod_id}`, lat: p.lat, lng: p.lon, label: p.name, mod_id: p.mod_id, current: p.current })),
                current: items.find(p => p.current) ?? null,
            };
        },
    });

    makeAction({
        type: 'PSG/Geo/View Cone', title: 'Geo View Cone', color: C_GET, notFound: true,
        desc: 'The view cone of the current panorama as a GeoJSON polygon: apex at the panorama position, direction = azimuth of the view + bearing, opening = horizontal field of view. Connect it after Events On View Change and send it to OLY Layer Add GeoJSON (same layer name = the cone is replaced).',
        inputs: [['positions', 'array']],
        outputs: [['geojson', 'object'], ['heading', 'number'], ['hfov', 'number']],
        init() {
            this.addProperty('length', 30, 'number');
            this.addWidget('number', 'length', 30, v => { this.properties.length = v; }, { property: 'length', min: 1, max: 5000, step: 100, precision: 0 });
        },
        size: [230, 110],
        help: {
            inputs: { positions: POS_GEO },
            not_found: 'event — the current panorama has no position in positions',
            outputs: {
                geojson: 'object — Feature with a Polygon; properties: heading, hfov, length, mod_id',
                heading: 'number — geographic direction of the view, degrees from north clockwise',
                hfov: 'number — horizontal field of view, degrees',
            },
            properties: { length: 'number — length of the cone, metres' },
        },
        run(api) {
            const pin = _in(this, 'positions');
            const pos = Array.isArray(pin) ? pin : api.savedGeoPositions();
            const cur = api.tourCurrent();
            const p = pos.map(toPos).find(x => x && String(x.mod_id) === String(cur?.mod_id));
            if (!p) return false;
            const v = api.getView();
            const heading = ((v.az + p.bearing) % 360 + 360) % 360;
            const half = Math.min(179, Number(v.hfov) || 60) / 2;
            const L = Math.max(1, Number(this.properties.length) || 30), R = 6371008.8;
            const pt = (deg) => {   // punto a distanza L in direzione deg (approssimazione locale, L piccola)
                const t = deg * Math.PI / 180;
                return [p.lon + (L * Math.sin(t) / (R * Math.cos(p.lat * Math.PI / 180))) * 180 / Math.PI,
                        p.lat + (L * Math.cos(t) / R) * 180 / Math.PI];
            };
            const ring = [[p.lon, p.lat]];
            const n = 16;
            for (let i = 0; i <= n; i++) ring.push(pt(heading - half + (2 * half * i) / n));
            ring.push([p.lon, p.lat]);
            return {
                geojson: { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] },
                    properties: { heading: Math.round(heading * 100) / 100, hfov: Math.round(2 * half * 100) / 100, length: L, mod_id: p.mod_id } },
                heading: Math.round(heading * 100) / 100,
                hfov: Math.round(2 * half * 100) / 100,
            };
        },
    });

    // ── Station (teodoliti virtuali, con Tools/Survey/*) ─────────────────────

    const STATION_HELP = 'object — {x, y, z, R, heading, tilt, tiltDir, node}: station of the panorama saved in its model (psg.station)';

    makeAction({
        type: 'PSG/Station/Get', title: 'Station Get', color: C_GET, notFound: true,
        desc: 'The station (position and orientation) saved for a panorama of the object, ready for Tools/Survey/Intersection.',
        inputs: [['node', 'string']],
        outputs: [['station', 'object']],
        init() { addText(this, 'node', ''); },
        size: [220, 80],
        help: {
            inputs: { node: 'string — mod_id, model name or index; empty = the current panorama' },
            not_found: 'event — that panorama has no saved station',
            outputs: { station: STATION_HELP },
        },
        run(api) { const s0 = api.getStation(_strIn(this, 'node', 'node')); return s0 ? { station: s0 } : false; },
    });

    makeAction({
        type: 'PSG/Station/Save', title: 'Station Save', color: C_CREATE,
        desc: 'Saves in the model of the current panorama the station computed by Tools/Survey/Resection 3D (author level).',
        inputs: [['station', 'object']],
        help: { inputs: { station: 'object — {x, y, z, R, …} from Survey Resection 3D' }, done: 'event — emitted after saving' },
        async run(api) { const ok = await api.saveStation(_in(this, 'station')); if (!ok) throw new Error('not saved (author level needed?)'); },
    });

    // ── Tour ─────────────────────────────────────────────────────────────────

    makeAction({
        type: 'PSG/Tour/Go', title: 'Tour Go', notFound: true,
        desc: 'Moves the virtual tour to another panorama of the object (model id, model name, or index 0, 1…).',
        inputs: [['node', 'string']],
        outputs: [['current', 'object']],
        init() { addText(this, 'node', ''); },
        size: [220, 90],
        help: {
            inputs: { node: 'string — mod_id, model name or index; if connected it prevails on the widget' },
            done: 'event — emitted when the panorama is loaded',
            not_found: 'event — no such panorama, or it cannot be shown (different type)',
            outputs: { current: NODE_HELP },
        },
        async run(api) {
            const ok = await api.tourGo(_strIn(this, 'node', 'node'));
            return ok ? { current: api.tourCurrent() } : false;
        },
    });

    makeAction({
        type: 'PSG/Tour/Current', title: 'Tour Current', color: C_GET,
        desc: 'The panorama shown now.',
        outputs: [['node', 'object']],
        help: { outputs: { node: NODE_HELP } },
        run: api => ({ node: api.tourCurrent() }),
    });

    makeAction({
        type: 'PSG/Tour/Nodes', title: 'Tour Nodes', color: C_GET,
        desc: 'All the panoramas of the object (the nodes of the tour).',
        outputs: [['nodes', 'array']],
        help: { outputs: { nodes: 'array of {index, mod_id, name, usable}' } },
        run: api => ({ nodes: api.tourNodes() }),
    });

    makeAction({
        type: 'PSG/Tour/Arrows', title: 'Tour Arrows',
        desc: 'Shows or hides the arrows of the tour links.',
        inputs: [['visible', 'boolean']],
        init() { addToggle(this, 'visible', true); },
        size: [220, 80],
        help: { inputs: { visible: 'boolean — if connected it prevails on the widget' } },
        run(api) { api.setArrows(_linked(this, 'visible') ? !!_in(this, 'visible') : !!this.properties.visible); },
    });

}
