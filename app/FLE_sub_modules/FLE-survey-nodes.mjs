// app/FLE_sub_modules/FLE-survey-nodes.mjs — nodi Tools/Survey/* (teodoliti virtuali, 2026-12-08)
// Uso generale, non legati a un'App: calcoli in app/shared/survey-math.mjs.
// Convenzioni: mondo X = Est, Y = Nord, Z = Alto; osservazioni {name, az, ze} in gradi
// (az orario dallo 0° della stazione, ze zenitale: 90 = orizzonte), come PSG/Point/List.
// Regole: _doc/guide-fle-regole-nodi.md (done primo, porte per nome, nodi a evento senza onExecute).

import { resection3D, intersect, parseKnownPoints } from "../shared/survey-math.mjs";
import { findDepthAdapter } from "../shared/survey-depth.mjs";

export function registerSurveyNodes(LG) {
    if (!LG || window._SURVEY_NODES_REGISTERED) return;
    window._SURVEY_NODES_REGISTERED = true;
    const ACTION = LG.ACTION ?? -1, EVENT = LG.EVENT ?? -1;
    const C = ['#3a2f12', '#5c4a1a'];   // famiglia Tools: ocra
    const _out  = (n, name, v) => { const i = n.findOutputSlot(name); if (i >= 0) n.setOutputData(i, v); };
    const _fire = (n, name)    => { const i = n.findOutputSlot(name); if (i >= 0) n.triggerSlot(i); };
    const _in   = (n, name)    => { const i = n.findInputSlot(name); return i >= 0 ? n.getInputData(i) : undefined; };
    const _linked = (n, name)  => { const i = n.findInputSlot(name); return i >= 0 && n.inputs[i]?.link != null; };
    const OBS = 'array of {name, az, ze} — observations in degrees (e.g. PSG/Point/List): az clockwise from the station 0°, ze zenith angle (90 = horizon)';
    const KNOWN = 'array of {name, x, y, z} — known points (X = East, Y = North, Z = up), matched to the observations by name';
    const STATION = 'object — {x, y, z, R, heading, tilt, tiltDir}: position, orientation (R 3×3 row-major, local → world), heading = azimuth of the station 0°, tilt in degrees';

    function run(node, fn) {
        node.clearError?.();
        try {
            const r = fn();
            if (r === false) { _fire(node, 'not_found'); return; }
            for (const [k, v] of Object.entries(r || {})) _out(node, k, v);
            _fire(node, 'done');
        } catch (e) { node.triggerError?.(e); }
    }

    // ── Known Points ─────────────────────────────────────────────────────────
    function KnownPoints() {
        this.addInput('trigger', ACTION);
        this.addInput('text', 'string');
        this.addOutput('done', EVENT);
        this.addOutput('points', 'array');
        this.addOutput('count', 'number');
        this.addProperty('text', 'name, x, y, z\n', 'string');
        this.addWidget('text', 'points (name, x, y, z per line)', this.properties.text, v => { this.properties.text = v; }, { property: 'text', multiline: true });
        this.color = C[0]; this.bgcolor = C[1];
        this.size = [280, 110];
    }
    KnownPoints.title = 'Survey Known Points';
    KnownPoints.desc = 'Known points typed in the node or received as text: one point per line "name, x, y, z" (separators , ; tab or spaces; # comment; header lines are skipped) or a JSON array. X = East, Y = North, Z = up.';
    KnownPoints.error_output = true;
    KnownPoints.portHelp = {
        inputs: { trigger: 'event — reads the points', text: 'string — CSV/TSV/JSON text (e.g. from File IO); if connected it prevails on the property' },
        outputs: { done: 'event — emitted after the outputs are written', points: KNOWN, count: 'number', error: 'error — text not readable' },
        properties: { text: 'string — the points, one per line' },
    };
    KnownPoints.prototype.onAction = function () {
        run(this, () => {
            const pts = parseKnownPoints(_linked(this, 'text') ? _in(this, 'text') : this.properties.text);
            return { points: pts, count: pts.length };
        });
    };
    LG.registerNodeType('Tools/Survey/Known Points', KnownPoints);

    // ── Resection 3D ─────────────────────────────────────────────────────────
    function Resection3D() {
        this.addInput('trigger', ACTION);
        this.addInput('known', 'array');
        this.addInput('observations', 'array');
        this.addOutput('done', EVENT);
        this.addOutput('not_found', EVENT);
        this.addOutput('station', 'object');
        this.addOutput('residuals', 'array');
        this.addOutput('rms', 'number');
        this.color = C[0]; this.bgcolor = C[1];
        this.size = [240, 130];
    }
    Resection3D.title = 'Survey Resection 3D';
    Resection3D.desc = 'Resection (backsight intersection): position and orientation of a station (e.g. a panorama) from at least 3 known points and their observed directions. With 3 points the solution is exact; with 5–6 points the residuals show wrong points. Also estimates a small tilt (panorama not perfectly level).';
    Resection3D.error_output = true;
    Resection3D.portHelp = {
        inputs: { trigger: 'event — computes', known: KNOWN, observations: OBS },
        outputs: {
            done: 'event — emitted after the outputs are written',
            not_found: 'event — fewer than 3 observations match a known point (by name), or no solution',
            station: STATION,
            residuals: 'array of {name, deg, offset} — angular residual (degrees) and lateral offset at the point distance (survey units)',
            rms: 'number — root mean square angular residual, degrees',
            error: 'error — inputs are not arrays',
        },
    };
    Resection3D.prototype.onAction = function () {
        run(this, () => {
            const k = _in(this, 'known'), o = _in(this, 'observations');
            if (!Array.isArray(k) || !Array.isArray(o)) throw new Error('known and observations must be arrays');
            const r = resection3D(k, o);
            if (!r) return false;
            const station = { x: r.x, y: r.y, z: r.z, R: r.R, heading: r.heading, tilt: r.tilt, tiltDir: r.tiltDir };
            return { station, residuals: r.residuals, rms: r.rms };
        });
    };
    LG.registerNodeType('Tools/Survey/Resection 3D', Resection3D);

    // ── Intersection ─────────────────────────────────────────────────────────
    function Intersection() {
        this.addInput('trigger', ACTION);
        this.addInput('stationA', 'object');
        this.addInput('observationsA', 'array');
        this.addInput('stationB', 'object');
        this.addInput('observationsB', 'array');
        this.addInput('more', 'array');
        this.addOutput('done', EVENT);
        this.addOutput('points', 'array');
        this.addOutput('count', 'number');
        this.color = C[0]; this.bgcolor = C[1];
        this.size = [250, 150];
    }
    Intersection.title = 'Survey Intersection';
    Intersection.desc = 'Forward intersection: 3D coordinates of the points observed (same name) from two or more oriented stations (from Survey Resection 3D or PSG/Station/Get). For each point: the residual distance of the rays and the smallest angle between them (below about 10° the intersection is weak).';
    Intersection.error_output = true;
    Intersection.portHelp = {
        inputs: {
            trigger: 'event — computes',
            stationA: STATION, observationsA: OBS, stationB: STATION, observationsB: OBS,
            more: 'array of {station, observations} — further stations (optional)',
        },
        outputs: {
            done: 'event — emitted after the outputs are written',
            points: 'array of {name, x, y, z, rays, rms, max, angle} — rms/max: distance of the rays from the point (survey units); angle: smallest angle between rays, degrees',
            count: 'number',
            error: 'error — no valid station',
        },
    };
    Intersection.prototype.onAction = function () {
        run(this, () => {
            const sets = [
                { station: _in(this, 'stationA'), observations: _in(this, 'observationsA') },
                { station: _in(this, 'stationB'), observations: _in(this, 'observationsB') },
                ...(Array.isArray(_in(this, 'more')) ? _in(this, 'more') : []),
            ].filter((s) => s?.station && Array.isArray(s.observations));
            if (sets.length < 2) throw new Error('at least two stations with observations are needed');
            const pts = intersect(sets);
            return { points: pts, count: pts.length };
        });
    };
    LG.registerNodeType('Tools/Survey/Intersection', Intersection);

    // ── Depth Point / Depth Scale: mappa delle distanze (EXR), adattatore dell'App (survey-depth.mjs) ──
    const NO_ADAPTER = 'no panorama with a depth map here: these nodes work in the flow of a TJS object (marked panorama sphere) or of a PSG object (psg.depth)';
    const POINT_IN = 'object — the point: PSG {name, az, ze, x, y} (Point List, Events On Pick) or TJS {u, v} / collimated point (Pick). Not connected: "label", else the last hit point (TJS)';
    const TARGET_IN = 'TJS: the panorama sphere (Object3D) or its name; PSG: the panorama (mod_id, name or index). Not connected: TJS the sphere of the point / first marked sphere, PSG the current panorama';

    function addProp(node, name, def, type, label = name) {
        node.addProperty(name, def, type);
        const kind = type === 'number' ? 'number' : type === 'boolean' ? 'toggle' : 'text';
        node.addWidget(kind, label, def, v => { node.properties[name] = v; }, { property: name, ...(kind === 'number' ? { min: 0, step: 0.1, precision: 3 } : {}) });
    }

    function DepthPoint() {
        this.addInput('trigger', ACTION);
        this.addInput('point', 'object');
        this.addInput('target', 0);
        this.addInput('url', 'string');
        this.addInput('scale', 'number');
        this.addOutput('done', EVENT);
        this.addOutput('point', 'object');
        this.addOutput('local', 'object');
        this.addOutput('distance', 'number');
        this.addOutput('found', 'boolean');
        addProp(this, 'label', '', 'string', 'point label');
        this.color = C[0]; this.bgcolor = C[1];
        this.size = [250, 170];
    }
    DepthPoint.title = 'Survey Depth Point';
    DepthPoint.desc = '3D point of a point of a panorama from its depth map (EXR from MoGe / DA2): station + direction × distance × scale. Works on TJS panorama spheres and on PSG panoramas.';
    DepthPoint.error_output = true;
    DepthPoint.portHelp = {
        inputs: {
            trigger: 'event — computes', point: POINT_IN, target: TARGET_IN,
            url: 'string — EXR to use instead of the one linked to the panorama', scale: 'number — overrides the scale of the panorama',
        },
        outputs: {
            done: 'event — fired after the computation (also when the pixel is not valid: see found)',
            point: '{x,y,z} — the point: TJS world; PSG survey coordinates if the panorama has a station (PSG/Station/Save), else = local',
            local: '{x,y,z} — the point from the station (centre of the panorama), same units',
            distance: 'number — distance from the station (map value × scale)',
            found: 'boolean — false if the pixel has no valid distance or there is no map',
            error: 'error — no TJS/PSG panorama in this flow',
        },
        properties: { label: 'string — name/label of a picked point, used when "point" is not connected' },
    };
    DepthPoint.prototype.onAction = function () {
        const node = this, ctx = node.graph?._appContext;
        node.clearError?.();
        const ad = findDepthAdapter(ctx);
        if (!ad) { node.triggerError?.(new Error(NO_ADAPTER)); return; }
        const sc = Number(_in(node, 'scale'));
        ad.point(node, ctx, { point: _in(node, 'point'), label: String(node.properties.label || '').trim(), target: _in(node, 'target'),
            url: _in(node, 'url'), scale: Number.isFinite(sc) && sc > 0 ? sc : undefined })
            .then((r) => {
                if (r?.found) { _out(node, 'point', r.point); _out(node, 'local', r.local); _out(node, 'distance', r.distance); }
                _out(node, 'found', !!r?.found);
                _fire(node, 'done');
            })
            .catch((e) => node.triggerError?.(e));
    };
    LG.registerNodeType('Tools/Survey/Depth Point', DepthPoint);

    function DepthScale() {
        this.addInput('trigger', ACTION);
        this.addInput('pointA', 'object');
        this.addInput('pointB', 'object');
        this.addInput('distance', 'number');
        this.addInput('target', 0);
        this.addOutput('done', EVENT);
        this.addOutput('scale', 'number');
        this.addOutput('rawLength', 'number');
        this.addOutput('found', 'boolean');
        addProp(this, 'labelA', 'P1', 'string', 'point A');
        addProp(this, 'labelB', 'P2', 'string', 'point B');
        addProp(this, 'distance', 1, 'number', 'known distance');
        addProp(this, 'apply', true, 'boolean', 'apply to panorama');
        this.color = C[0]; this.bgcolor = C[1];
        this.size = [260, 210];
    }
    DepthScale.title = 'Survey Depth Scale';
    DepthScale.desc = 'Calibration of a depth map (MoGe / DA2 give relative distances): the scale that makes the distance between two points equal to a known distance. With "apply" it is set on the panorama (TJS: the sphere and its collimated points; PSG: saved in psg.depth.scale, author level).';
    DepthScale.error_output = true;
    DepthScale.portHelp = {
        inputs: {
            trigger: 'event — computes', pointA: POINT_IN.replace('"label"', '"point A"'), pointB: POINT_IN.replace('"label"', '"point B"'),
            distance: 'number — real distance between the two points; overrides the property', target: TARGET_IN,
        },
        outputs: {
            done: 'event — fired after the computation', scale: 'number — units per map unit',
            rawLength: 'number — distance between the two points with scale 1', found: 'boolean — false if a point or the map is missing',
            error: 'error — no TJS/PSG panorama in this flow',
        },
        properties: { labelA: 'string — first picked point', labelB: 'string — second picked point', distance: 'number — known distance', apply: 'boolean — set the scale on the panorama' },
    };
    DepthScale.prototype.onAction = function () {
        const node = this, ctx = node.graph?._appContext;
        node.clearError?.();
        const ad = findDepthAdapter(ctx);
        if (!ad) { node.triggerError?.(new Error(NO_ADAPTER)); return; }
        const kIn = Number(_in(node, 'distance'));
        const known = Number.isFinite(kIn) && kIn > 0 ? kIn : Number(node.properties.distance);
        ad.scale(node, ctx, { pointA: _in(node, 'pointA'), pointB: _in(node, 'pointB'), labelA: String(node.properties.labelA || '').trim(),
            labelB: String(node.properties.labelB || '').trim(), known, target: _in(node, 'target'), apply: !!node.properties.apply })
            .then((r) => {
                if (r?.found) { _out(node, 'scale', r.scale); _out(node, 'rawLength', r.rawLength); }
                _out(node, 'found', !!r?.found);
                _fire(node, 'done');
            })
            .catch((e) => node.triggerError?.(e));
    };
    LG.registerNodeType('Tools/Survey/Depth Scale', DepthScale);
}
