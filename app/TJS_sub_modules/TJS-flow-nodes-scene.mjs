// TJS_sub_modules/TJS-flow-nodes-scene.mjs
//
//   TJS/Scene/From JSON   costruisce nel pannello una scena descritta in JSON (2026-11-25): solidi
//                         elementari, rivoluzioni, estrusioni, gruppi, ripetizioni, parametri.
//                         Scritta da un modello linguistico (Ollama Chat con "format") o a mano.
//
// Linguaggio: app/shared/scene-json.mjs, _doc/arch-scene-json.md. La stessa scena diventa un .3dm
// con Params/Scene/Save 3DM (FLE_sub_modules/FLE-scene-nodes.mjs).
// Registrato da registerTJSFlowNodes() (TJS-flow-nodes.mjs).

import { THREE } from './TJS-loaders.mjs';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { sceneParse, sceneExpand, latheMesh, sweepMesh, curveBeziers, sampleBeziers, samplePath } from '../shared/scene-json.mjs';
import { sceneHasBooleans, sceneSolve, booleanMesh } from '../shared/scene-solids.mjs';

/** Geometria Three.js (Z in alto, come il JSON) di una foglia dell'albero. */
function buildGeometry(g) {
    if (g.kind === 'box') return new THREE.BoxGeometry(...g.size).translate(0, 0, g.size[2] / 2);
    if (g.kind === 'sphere') return new THREE.SphereGeometry(g.radius, 48, 32).rotateX(Math.PI / 2);
    if (g.kind === 'torus') return new THREE.TorusGeometry(g.radius, g.tube, 24, 72);
    if (g.kind === 'lathe') {
        const m = latheMesh(g, 48);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(m.positions, 3));
        geo.setAttribute('normal',   new THREE.Float32BufferAttribute(m.normals, 3));
        geo.setAttribute('uv',       new THREE.Float32BufferAttribute(m.uvs, 2));
        geo.setIndex(m.indices);
        return geo;
    }
    if (g.kind === 'extrude') {
        const ring = (segs) => samplePath(segs, 12).slice(0, -1).map(([x, y]) => new THREE.Vector2(x, y));
        const shape = new THREE.Shape(ring(g.outer));
        shape.holes = g.holes.map(h => new THREE.Path(ring(h)));
        const geo = new THREE.ExtrudeGeometry(shape, { depth: g.depth, bevelEnabled: false });
        const curved = [g.outer, ...g.holes].some(r => r.some(s => s.t !== 'l'));
        return curved ? toCreasedNormals(geo, Math.PI / 9) : geo;
    }
    if (g.kind === 'sweep' || g.kind === 'boolean') {   // spigoli vivi oltre 20°, il resto sfumato
        const m = g.kind === 'boolean' ? booleanMesh(g)
            : sweepMesh(g, (pts) => THREE.ShapeUtils.triangulateShape(pts.map(([x, y]) => new THREE.Vector2(x, y)), []));
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(m.positions, 3));
        geo.setIndex(new THREE.Uint32BufferAttribute(m.indices, 1));
        return toCreasedNormals(geo, Math.PI / 9);
    }
    if (g.kind === 'line') {
        const pts = g.smooth ? sampleBeziers(curveBeziers(g.points, g.closed), 12) : g.points;
        return new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(...p)));
    }
    if (g.kind === 'mesh') {   // facce piane: vertici non condivisi
        const pos = [];
        const push = (i) => pos.push(...g.vertices[i]);
        for (const f of g.faces) {
            push(f[0]); push(f[1]); push(f[2]);
            if (f.length === 4) { push(f[0]); push(f[2]); push(f[3]); }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.computeVertexNormals();
        return geo;
    }
    throw new Error(`unknown kind ${g.kind}`);
}

/**
 * THREE.Group di una scena già espansa (sceneExpand; con booleane anche sceneSolve), con Y in alto come il pannello. Le copie di una
 * ripetizione condividono geometria e materiale. { group, count, params }
 */
export function tjsBuildScene(scene) {
    const geos = new Map(), mats = new Map();
    const geometryOf = (g) => {
        const k = JSON.stringify(g);
        if (!geos.has(k)) geos.set(k, buildGeometry(g));
        return geos.get(k);
    };
    const materialOf = (n) => {
        const line = n.geom.kind === 'line', both = n.geom.kind === 'mesh' || (n.geom.kind === 'lathe' && n.geom.angle < 360);
        const k = `${line}|${both}|${n.color}|${n.opacity}`;
        if (!mats.has(k)) {
            const opt = { color: new THREE.Color(n.color), transparent: n.opacity < 1, opacity: n.opacity };
            mats.set(k, line ? new THREE.LineBasicMaterial(opt)
                : new THREE.MeshStandardMaterial({ ...opt, roughness: 0.85, metalness: 0, side: both ? THREE.DoubleSide : THREE.FrontSide }));
        }
        return mats.get(k);
    };
    const add = (nodes, parent) => {
        for (const n of nodes) {
            let o;
            if (n.children) { o = new THREE.Group(); add(n.children, o); }
            else if (n.geom.kind === 'line') o = new THREE.Line(geometryOf(n.geom), materialOf(n));
            else { o = new THREE.Mesh(geometryOf(n.geom), materialOf(n)); o.castShadow = true; o.receiveShadow = true; }
            o.name = n.name;
            if (n.layer) o.userData.layer = n.layer;
            new THREE.Matrix4().set(...n.matrix).decompose(o.position, o.quaternion, o.scale);
            parent.add(o);
        }
    };
    const group = new THREE.Group();
    group.name = scene.name;
    add(scene.children, group);
    group.rotation.x = -Math.PI / 2;   // Z in alto → Y in alto
    group.userData.sceneJson = { params: scene.params };
    group.updateMatrixWorld(true);
    return { group, count: scene.count, params: scene.params };
}

/** helpers: { fitCamera(ctx, obj), disposeTree(obj), dirty(node) } da TJS-flow-nodes.mjs */
export function registerTJSSceneNodes({ fitCamera, disposeTree, dirty }) {
    const LG = window.LiteGraph;
    if (!LG || window._TJS_SCENE_NODES_REGISTERED) return;
    window._TJS_SCENE_NODES_REGISTERED = true;

    const OPT_OUT = [['count', 'number'], ['params', 'object']];

    function TJSSceneFromJSON() {
        this.addProperty('addToScene', true, 'boolean');
        this.addProperty('replace',    true, 'boolean');
        this.addProperty('fitCamera',  true, 'boolean');
        this.addWidget('toggle', 'add to scene',         true, v => { this.properties.addToScene = v; }, { property: 'addToScene' });
        this.addWidget('toggle', 'replace the previous', true, v => { this.properties.replace = v; },    { property: 'replace' });
        this.addWidget('toggle', 'fit camera',           true, v => { this.properties.fitCamera = v; },  { property: 'fitCamera' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('scene',   0);
        this.addInput('params',  'object');
        this.addOutput('done',   LG.EVENT);
        this.addOutput('object', 0);
        this._built = [];
        this._status = '';
        this.color   = '#064e3b';   // famiglia Creazione (intensa)
        this.bgcolor = '#065f46';
        this.size    = [260, 190];
    }
    TJSSceneFromJSON.error_output = true;
    TJSSceneFromJSON.title = 'Scene From JSON';
    TJSSceneFromJSON.desc  = 'Builds in the panel a 3D scene described in JSON (boxes, cylinders, revolutions, extrusions, sections along a path, boolean operations, groups, repetitions, parameters): written by a language model (Ollama Chat + Params/Scene/Format) or by hand. If the scene has errors nothing changes';
    TJSSceneFromJSON.portHelp = {
        inputs: {
            trigger: 'event — builds the scene',
            scene:   'text or object — the scene JSON, e.g. "response" of Ollama Chat or the payload of an App Bus Receiver (with or without { value }). Metres, Z up: it is turned to the Y up of the panel',
            params:  'object { name: number } — values that replace the parameters declared in the scene, e.g. from sliders: the same scene is rebuilt with other measures, without asking the model again. Names not declared are ignored; empty = the values of the scene',
        },
        outputs: {
            done:   'event — scene built (and added, if the widget is on)',
            object: 'THREE.Group — the scene; with "add to scene" on it is a child of the models root, otherwise it is only provided (e.g. for TJS/Scene/AddObject)',
            count:  'number — how many objects it contains, repetitions included (optional: right click → Outputs)',
            params: 'object { name: number } — the parameters of the scene with their values, e.g. to prepare sliders (optional: right click → Outputs)',
            error:  'event — the scene is not valid JSON or has errors: the message lists them (it can go back to the model with Flow/Error Info). Port hidden by default: right click → Show error',
        },
        properties: {
            addToScene: 'true: the scene is added to the models of the panel',
            replace:    'true: removes (and frees from memory) the scene built before by this node',
            fitCamera:  'true: the camera frames a new scene; it stays still when the same objects arrive with other values of the parameters (e.g. from sliders)',
        },
    };
    TJSSceneFromJSON.prototype.onGetOutputs = function () {
        return OPT_OUT.filter(([n]) => this.findOutputSlot(n) === -1).map(([n, t]) => [n, t, { removable: true }]);
    };
    TJSSceneFromJSON.prototype.onConfigure = function () {
        for (const o of this.outputs ?? []) if (OPT_OUT.some(([n]) => n === o.name)) o.removable = true;
    };
    TJSSceneFromJSON.prototype._set = function (name, v) {
        const i = this.findOutputSlot(name);
        if (i !== -1) this.setOutputData(i, v);
    };
    TJSSceneFromJSON.prototype._clear = function () {
        for (const g of this._built) { g.removeFromParent(); disposeTree(g); }
        this._built = [];
    };
    TJSSceneFromJSON.prototype.onAction = async function () {
        const seq = this._seq = (this._seq ?? 0) + 1;
        const ctx = this.graph?._appContext;
        const parent = ctx?.modelsRoot ?? ctx?.scene;
        this.clearError?.();
        const input = this.getInputData(this.findInputSlot('scene'));
        const params = this.getInputData(this.findInputSlot('params'));
        let built;
        try {
            if (input == null || input === '') throw new Error('empty scene');
            const scene = sceneExpand(input, params && typeof params === 'object' ? params : null);
            // solo con booleane si aspetta (Manifold): nel frattempo può arrivare una scena più recente
            if (sceneHasBooleans(scene)) { await sceneSolve(scene); if (seq !== this._seq) return; }
            built = tjsBuildScene(scene);
        } catch (err) {
            if (seq !== this._seq) return;
            this._status = '';
            this.triggerError?.(err);
            return;
        }
        if (this.properties.replace !== false) this._clear();
        this._built.push(built.group);
        if (this.properties.addToScene !== false && parent) {
            parent.add(built.group);
            // stessi oggetti con altre misure (cursori): la camera resta dov'è
            const { name, objects } = sceneParse(input);
            const key = JSON.stringify([name, objects]);
            if (this.properties.fitCamera !== false && key !== this._fitKey) fitCamera(ctx, built.group);
            this._fitKey = key;
        }
        this._status = `${built.group.name} · ${built.count} objects`;
        dirty(this);
        this.setDirtyCanvas?.(true, false);
        this._set('object', built.group);
        this._set('count', built.count);
        this._set('params', built.params);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    TJSSceneFromJSON.prototype.onRemoved = function () { this._seq = (this._seq ?? 0) + 1; this._clear(); dirty(this); };
    TJSSceneFromJSON.prototype.onDrawForeground = function (c) {
        if (!this._status || this.research_error || this.flags.collapsed) return;
        c.save();
        c.font = '9px monospace';
        c.fillStyle = 'rgba(255,255,255,0.45)';
        const max = Math.max(10, Math.floor((this.size[0] - 12) / 5.4));
        c.fillText(this._status.length > max ? this._status.slice(0, max - 1) + '…' : this._status, 6, this.size[1] - 6);
        c.restore();
    };
    LG.registerNodeType('TJS/Scene/From JSON', TJSSceneFromJSON);
}
