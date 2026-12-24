'use strict';
/**
 * view.js - which part of the camera's picture is shown. Node 8.
 *
 *   createView({ file, log }) -> { get(), step(key, dir), reset() }
 *       get() = { zoom, across, down }            kept in view.json (fine steps: no long lists in BMW's menu)
 *         zoom    100-250 %: 100 is the camera's whole height
 *         across  0-100 %: 0 is the end of the picture toward the car's rear, 100 toward its front (both sides alike)
 *         down    0-100 %: 0 is the top, 100 the bottom (nothing to move at zoom 100)
 *
 * The camera looks sideways out of the mirror, so the rear is at the left of the left camera's picture and at the right of
 * the right one's (recordings of a G05 show it: the tail lights' red at that end, the headlights' white at the other).
 */
const fs = require('fs');

const RANGE = { zoom: { min: 100, max: 250, step: 10, def: 100 }, across: { min: 0, max: 100, step: 5, def: 0 }, down: { min: 0, max: 100, step: 5, def: 50 } };
const KEYS = Object.keys(RANGE);

const fit = (k, v) => { const r = RANGE[k]; return typeof v === 'number' && isFinite(v) ? Math.max(r.min, Math.min(r.max, Math.round(v))) : r.def; };

function createView(o) {
    const v = {};
    const set = (from) => KEYS.forEach((k) => { v[k] = fit(k, from && from[k]); });
    set(null);
    if (o.file) {
        try { if (fs.existsSync(o.file)) set(JSON.parse(fs.readFileSync(o.file, 'utf8'))); } catch (e) { o.log.warn('view.json not read: ' + e.message); }
    }
    const save = () => {
        if (!o.file) return;
        try { fs.writeFileSync(o.file + '.tmp', JSON.stringify(v)); fs.renameSync(o.file + '.tmp', o.file); } catch (e) { o.log.warn('view.json not saved: ' + e.message); }
    };
    return {
        get: () => Object.assign({}, v),
        step(k, dir) {
            if (!RANGE[k]) return false;
            const was = v[k];
            v[k] = fit(k, v[k] + dir * RANGE[k].step);
            if (v[k] === was) return false;
            save();
            return true;
        },
        reset() { set(null); save(); },
    };
}

module.exports = { createView, RANGE };
