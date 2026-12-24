'use strict';
/**
 * moon.js - the Half Moon layout (setting layout 'moon'): one wide rev arc over the whole panel, built of blocks that
 * light up one by one (a block every 100 rpm), the needle over it, the speed large under it; oil, coolant and a small
 * fuel gauge on the left, boost with its bar on the right.
 *
 * It is drawn pre-loaded only (preload.js), and lighter than the Arc layout: the blocks, the line over them, their
 * glow and the shift lights are one effect layer whose shader takes a few numbers (u_v: blocks lit, the lights' level;
 * u_col: the drive mode's colour), sent only when a block or a light changes. Needle and numerals are still pictures the
 * renderer turns and scales, the figures come from glyph atlases, as in Arc. On a cluster-render that cannot do that
 * the app falls back to Arc (cluster.js preloadFailed).
 *
 * BMW's own bottom bar (clock, range, outside temperature, drive mode, gear, warning lights) always stays uncovered: a
 * KOMBI whose bar is covered draws black boxes over the layout, one of them on this arc's right end (x 1406-1597,
 * y 342-419). Nothing of ours reaches below BOTTOM, nothing with ink below y 646 (Cluster Layouts' and idv7lol's
 * measure), and the backgrounds fade to black there so the bar joins on without an edge. The arc's top line is at
 * y 170, clear of the driver camera (it ends at about y 147) whatever the camera setting.
 *
 * Panel pixels throughout. The arc's middle is below the panel's bottom edge.
 */
const F = require('./faces');
const A = require('./arc');
const { Canvas } = F;
const RAD = Math.PI / 180;

const CX = 960, CY = 822, R = 640;       // the arc's middle, its blocks' outer radius
const BAND = 78, SPAN = 66;              // the blocks' height; the arc runs from -SPAN to +SPAN degrees
const GAP = 0.16;                        // half the gap between two blocks, degrees
const R_LINE = R + 12;                   // the thin line over the blocks
const R_LIGHT = R + 24, H_LIGHT = 11;    // shift lights: from this radius, this high
const R_NUM = R - 128;
const ARC = { x: 320, y: 140, w: 1280, h: 480 };      // the effect layer
const BOTTOM = A.STRIP_TOP;               // y 658: from here down the panel is BMW's
const HYST = 0.15;                       // a block changes this far past its middle, so a steady rpm never flickers one

const clamp01 = (x) => (!(x > 0) ? 0 : x > 1 ? 1 : x);
/** The needle's place on this arc (degrees) from its place on Arc's dial (F.A0 .. F.A1), which the motion code uses. */
const angle = (ang) => -SPAN + 2 * SPAN * clamp01((ang - F.A0) / (F.A1 - F.A0));
const pol = (r, a) => [CX + r * Math.sin(a * RAD), CY - r * Math.cos(a * RAD)];

/** Blocks lit for an rpm, coming from `was` lit (HYST). */
function blocksLit(rpm, max, was) {
    const n = max / 100, v = Math.max(0, Math.min(n, (rpm > 0 ? rpm : 0) / 100));
    if (was != null && Math.abs(v - was) <= 0.5 + HYST && v > 0.5 && v < n) return was;
    return Math.max(0, Math.min(n, Math.round(v)));
}

/* ---------- the blocks, their line and glow, the shift lights: one shader ---------- */

/** What the shader draws. o: { max, redline, shift } */
function arcSpec(o) {
    const max = o.max || 8000, red = o.redline || 7000;
    return { w: ARC.w, h: ARC.h, cx: CX - ARC.x, cy: CY - ARC.y, r: R, band: BAND, span: SPAN, n: max / 100, red: red / 100, gap: GAP,
        line: R_LINE, lr: R_LIGHT, lh: H_LIGHT, l0: -SPAN + 2 * SPAN * (red - 2000) / max, ls: 2 * SPAN * 200 / max, lights: o.shift === false ? 0 : 10 };
}

function arcShader(S) {
    const f = (v) => { const s = String(Math.round(v * 100000) / 100000); return /[.e]/.test(s) ? s : s + '.0'; };
    const step = 2 * S.span / S.n;
    return [
        '#version 100',
        '// cc-moon ' + JSON.stringify(S),
        '#ifdef GL_FRAGMENT_PRECISION_HIGH',
        'precision highp float;',
        '#else',
        'precision mediump float;',
        '#endif',
        'uniform vec4 u_v;',                 // x: blocks lit, y: the lights' level
        'uniform vec4 u_col;',
        'varying vec2 v_uv;',
        'float c1(float x) { return clamp(x, 0.0, 1.0); }',
        'void main() {',
        '  vec2 q = v_uv * vec2(' + f(S.w) + ', ' + f(S.h) + ') - vec2(' + f(S.cx) + ', ' + f(S.cy) + ');',
        '  float r = length(q);',
        '  if (r < ' + f(S.r - 232) + ' || r > ' + f(S.r + 90) + ') { gl_FragColor = vec4(0.0); return; }',
        '  float th = degrees(atan(q.x, -q.y));',
        '  float px = radians(1.0) * r;',                       // pixels a degree here
        '  float lit = u_v.x * ' + f(step) + ' - ' + f(S.span) + ';',
        '  vec4 o = vec4(0.0);',
        // the glow: round the lit blocks, and a wash inside the arc under the needle
        '  if (u_v.x > 0.0) {',
        '    float dr = max(max(r - ' + f(S.r) + ', ' + f(S.r - S.band) + ' - r), 0.0);',
        '    float da = max(max(th - lit, -' + f(S.span) + ' - th), 0.0) * px;',
        '    float d = sqrt(dr * dr + da * da);',
        '    float t = c1((th + ' + f(S.span) + ') / (lit + ' + f(S.span) + '));',
        '    float g = (0.42 * exp(-d / 13.0) + 0.16 * exp(-d / 40.0)) * (0.35 + 0.65 * t) * c1((' + f(S.r + 90) + ' - r) / 30.0);',
        '    if (r < ' + f(S.r - S.band) + ') g += 0.26 * exp(-abs(th - lit) / 16.0) * c1((r - ' + f(S.r - 232) + ') / ' + f(232 - S.band) + ');',
        '    vec2 ed = min(v_uv, 1.0 - v_uv) * vec2(' + f(S.w) + ', ' + f(S.h) + ');',     // faded out at the layer's edges
        '    o = vec4(u_col.rgb, c1(g * c1(min(ed.x, ed.y) / 28.0)));',
        '  }',
        '  vec4 b = vec4(0.0);',
        '  if (r > ' + f(S.r - S.band - 1) + ' && r < ' + f(S.r + 1) + ') {',
        '    float u = (th + ' + f(S.span) + ') / ' + f(step) + ', i = floor(u), e = u - i;',
        '    if (i >= 0.0 && i < ' + f(S.n) + ') {',
        '      float cov = c1((min(e, 1.0 - e) * ' + f(step) + ' - ' + f(S.gap) + ') * px + 0.5) * c1(' + f(S.r) + ' - r + 0.5) * c1(r - ' + f(S.r - S.band) + ' + 0.5);',
        '      vec3 col = i >= ' + f(S.red) + ' ? vec3(0.49, 0.082, 0.071) : vec3(0.114, 0.129, 0.149);',
        '      if (i < u_v.x) {',
        '        float t = (i + 1.0) / u_v.x;',
        '        col = t < 0.8 ? u_col.rgb * (0.34 + 0.66 * t / 0.8) : mix(u_col.rgb, vec3(1.0), 0.76 * (t - 0.8) / 0.2);',
        '      }',
        '      b = vec4(col, cov);',
        '    }',
        '  } else if (abs(r - ' + f(S.line) + ') < 3.0 && abs(th) < ' + f(S.span) + ') {',
        '    b = th < lit ? vec4(u_col.rgb, c1(2.0 - abs(r - ' + f(S.line) + '))) : vec4(0.227, 0.247, 0.275, c1(1.5 - abs(r - ' + f(S.line) + ')));',
        '  } else if (' + f(S.lights) + ' > 0.0 && r > ' + f(S.lr - 1) + ' && r < ' + f(S.lr + S.lh + 1) + ') {',
        '    float u = (th - ' + f(S.l0) + ') / ' + f(S.ls) + ', i = floor(u), e = u - i;',
        '    if (i >= 0.0 && i < ' + f(S.lights) + ') {',
        '      float cov = c1((min(e, 1.0 - e) * ' + f(S.ls) + ' - 0.35) * px + 0.5) * c1(r - ' + f(S.lr) + ' + 0.5) * c1(' + f(S.lr + S.lh) + ' - r + 0.5);',
        '      bool all = u_v.y > ' + f(S.lights + 0.5) + ' && u_v.y < ' + f(S.lights + 1.5) + ';',
        '      bool on = all || (u_v.y < ' + f(S.lights + 0.5) + ' && i < u_v.y);',
        '      vec3 col = (all || i >= 7.0) ? vec3(1.0, 0.157, 0.157) : i >= 4.0 ? vec3(1.0, 0.784, 0.118) : vec3(0.157, 0.863, 0.353);',
        '      b = vec4(on ? col : col * 0.18, cov);',
        '    }',
        '  }',
        '  float a = b.a + o.a * (1.0 - b.a);',
        '  gl_FragColor = a > 0.0 ? vec4((b.rgb * b.a + o.rgb * o.a * (1.0 - b.a)) / a, a) : vec4(0.0);',
        '}',
    ].join('\n');
}

/** The shader's twin (tests, the desk stand-in): RGBA 0..255 at layer pixel (x, y); u: [lit, level], col: 0..1 each. */
function arcShade(S, u, col, x, y) {
    const c1 = clamp01, qx = x - S.cx, qy = y - S.cy, r = Math.hypot(qx, qy), step = 2 * S.span / S.n;
    if (r < S.r - 232 || r > S.r + 90) return [0, 0, 0, 0];
    const th = Math.atan2(qx, -qy) / RAD, px = RAD * r, lit = u[0] * step - S.span;
    let o = [0, 0, 0, 0], b = [0, 0, 0, 0];
    if (u[0] > 0) {
        const dr = Math.max(r - S.r, S.r - S.band - r, 0), da = Math.max(th - lit, -S.span - th, 0) * px, d = Math.hypot(dr, da);
        const t = c1((th + S.span) / (lit + S.span));
        let g = (0.42 * Math.exp(-d / 13) + 0.16 * Math.exp(-d / 40)) * (0.35 + 0.65 * t) * c1((S.r + 90 - r) / 30);
        if (r < S.r - S.band) g += 0.26 * Math.exp(-Math.abs(th - lit) / 16) * c1((r - (S.r - 232)) / (232 - S.band));
        o = [col[0], col[1], col[2], c1(g * c1(Math.min(x, S.w - x, y, S.h - y) / 28))];
    }
    if (r > S.r - S.band - 1 && r < S.r + 1) {
        const v = (th + S.span) / step, i = Math.floor(v), e = v - i;
        if (i >= 0 && i < S.n) {
            const cov = c1((Math.min(e, 1 - e) * step - S.gap) * px + 0.5) * c1(S.r - r + 0.5) * c1(r - (S.r - S.band) + 0.5);
            let c = i >= S.red ? [0.49, 0.082, 0.071] : [0.114, 0.129, 0.149];
            if (i < u[0]) {
                const t = (i + 1) / u[0];
                c = t < 0.8 ? col.map((k) => k * (0.34 + 0.66 * t / 0.8)) : col.map((k) => k + (1 - k) * 0.76 * (t - 0.8) / 0.2);
            }
            b = [c[0], c[1], c[2], cov];
        }
    } else if (Math.abs(r - S.line) < 3 && Math.abs(th) < S.span) {
        const w = Math.abs(r - S.line);
        b = th < lit ? [col[0], col[1], col[2], c1(2 - w)] : [0.227, 0.247, 0.275, c1(1.5 - w)];
    } else if (S.lights > 0 && r > S.lr - 1 && r < S.lr + S.lh + 1) {
        const v = (th - S.l0) / S.ls, i = Math.floor(v), e = v - i;
        if (i >= 0 && i < S.lights) {
            const cov = c1((Math.min(e, 1 - e) * S.ls - 0.35) * px + 0.5) * c1(r - S.lr + 0.5) * c1(S.lr + S.lh - r + 0.5);
            const all = u[1] > S.lights + 0.5 && u[1] < S.lights + 1.5, on = all || (u[1] < S.lights + 0.5 && i < u[1]);
            const c = all || i >= 7 ? [1, 0.157, 0.157] : i >= 4 ? [1, 0.784, 0.118] : [0.157, 0.863, 0.353];
            b = c.map((k) => (on ? k : k * 0.18)).concat([cov]);
        }
    }
    const a = b[3] + o[3] * (1 - b[3]);
    if (!(a > 0)) return [0, 0, 0, 0];
    return [0, 1, 2].map((k) => (b[k] * b[3] + o[k] * o[3] * (1 - b[3])) / a * 255).concat([a * 255]);
}

/* ---------- the needle and the numerals: pictures the renderer turns and scales ---------- */

const NEEDLE = { r0: R - 100, r1: R + 8, w: 13, pad: 8 };
/** The needle pointing straight up, "red glass" as Arc's: see-through, a pale outline. { cv, x, y, w, h, px, py }: its place and pivot. */
function needleSprite(theme) {
    const T = A.THEMES[theme] || A.THEMES.red, N = NEEDLE, w = 2 * (N.w + N.pad), h = N.r1 - N.r0 + 2 * N.pad, cx = w / 2, bot = h - N.pad;
    const cv = new Canvas(w, h).clear([0, 0, 0, 0]), hip = bot - (N.r1 - N.r0) * 0.3;
    const pts = [[cx, N.pad], [cx + N.w, hip], [cx + N.w * 0.72, bot], [cx - N.w * 0.72, bot], [cx - N.w, hip]];
    cv.convex(pts, T.core.slice(0, 3).concat([158]));
    cv.polyline(pts.concat([pts[0], pts[1]]), 2.6, T.edge.slice(0, 3).concat([255]));
    return { cv, w, h, x: CX - cx, y: CY - N.r1 - N.pad, px: cx, py: N.r1 + N.pad };
}
/** Numeral n's place (its middle). */
function numeralAt(n, max) { return pol(R_NUM, -SPAN + 2 * SPAN * n * 1000 / max); }
/** Its opacity for its scale (preload.js numeralScale): dim away from the needle, full at it; the redline's stay full. */
function numeralOpacity(scale, red) {
    if (red) return 1;
    const lo = 1 / (1 + A.NUM_GROW);
    return Math.round((0.6 + 0.4 * clamp01((scale - lo) / (1 - lo))) * 100) / 100;
}

/* ---------- the background: any of Arc's, near black inside the arc so the numerals and the speed stay clear (made to end
 * black at BMW's bar before this: arc.js openBackground) ---------- */
function shadeBackground(bg) {
    const cv = new Canvas(bg.w, bg.h), k = 1920 / bg.w;
    cv.d.set(bg.d);
    for (let y = 0; y < bg.h; y++) for (let x = 0; x < bg.w; x++) {
        let t = clamp01((R + 44 - Math.hypot((x + 0.5) * k - CX, (y + 0.5) * k - CY)) / 26);
        if (t <= 0) continue;
        t = 1 - 0.93 * t * t * (3 - 2 * t);
        const i = (y * bg.w + x) * 4;
        cv.d[i] = Math.round(cv.d[i] * t); cv.d[i + 1] = Math.round(cv.d[i + 1] * t); cv.d[i + 2] = Math.round(cv.d[i + 2] * t);
    }
    return cv;
}

/* ---------- the readouts ---------- */

/* the still parts (labels, units, fuel gauge): a picture each; the figures: effect layers over them, fields' q in
 * panel pixels, cx their middle, base their baseline in q */
const SPEED = 190, FIG = 60;
const PANELS = {
    left: { x: 60, y: 204, w: 260, h: 336 },
    right: { x: 1600, y: 204, w: 260, h: 40 },
    centre: { x: 840, y: 548, w: 240, h: 34 },
};
const FIELDS = {
    oil: { panel: 'left', atlas: 'figs60', q: { x: 60, y: 246, w: 260, h: 62 }, cx: 130 },
    cool: { panel: 'left', atlas: 'figs60', q: { x: 60, y: 390, w: 260, h: 62 }, cx: 130 },
    boost: { panel: 'right', atlas: 'figs60', q: { x: 1600, y: 246, w: 260, h: 62 }, cx: 130 },
    speed: { panel: 'centre', atlas: 'figs190', q: { x: 690, y: 386, w: 540, h: 158 }, cx: 270 },
    gear: { panel: 'centre', atlas: 'gear', q: { x: 840, y: 578, w: 240, h: 68 }, cx: 120 },
};
const SPEED_BASE = 150;                  // the speed's baseline in its box: panel y 536
/** Boost's bar: ten slanted segments over 0-25 psi, red from 20 (preload.js segbarShader draws it). */
const BAR = { q: { x: 1636, y: 312, w: 188, h: 20 }, max: 25,
    spec: { w: 188, h: 20, x0: 6, bw: 170, by: 5, bh: 10, n: 10, gap: 5, skew: 0.6, hot: 0.8, mk: 14, mh: 12,
        on: [245, 246, 248], off: [35, 38, 43], red: [238, 60, 50], redOff: [92, 24, 22], mark: A.ORANGE } };
function barU(psi) { return [psi == null || !isFinite(psi) ? 0 : Math.round(clamp01(psi / BAR.max) * BAR.spec.n) / BAR.spec.n, -1]; }

const LBL = (cv, x, y, s) => cv.text(s, x, y, 17, A.DIM, { font: 'orbm', align: 'center', literal: true, spacing: 4 });
const deg = (tu) => ' ' + (tu || '');
const setFig = (p, key, text, col) => { const g = p.gpu && p.gpu[key]; if (g) { g.text = String(text); g.col = col; g.cx = FIELDS[key].cx; g.unitW = 0; } };

/** All of them, from cluster.js arcTexts(). ps: { left: {p}, ... } */
function draw(ps, t) {
    const L = ps.left.p, l = t.left;
    L.cell('oilL', { x: 0, y: 0, w: 260, h: 36 }, l.tu, (cv) => LBL(cv, 130, 28, 'OIL' + deg(l.tu)));
    L.cell('coolL', { x: 0, y: 144, w: 260, h: 36 }, l.tu, (cv) => LBL(cv, 130, 172, 'COOLANT' + deg(l.tu)));
    setFig(L, 'oil', l.oil, l.oilWarn ? A.ORANGE : A.WHITE);
    setFig(L, 'cool', l.cool, l.coolWarn ? A.ORANGE : A.WHITE);
    // the small fuel gauge under coolant: eight segments between E and F; amber with a pump when low, as Arc's (the range
    // is on BMW's bar)
    const n = l.fuel == null || !isFinite(l.fuel) ? 0 : Math.max(l.fuel > 0 ? 1 : 0, Math.round(clamp01(l.fuel) * 8)), low = !!l.lowFuel;
    L.cell('fuel', { x: 0, y: 292, w: 260, h: 36 }, n + '|' + low, (cv) => {
        for (let i = 0; i < 8; i++) {
            const x = 59 + i * 18.6;
            cv.convex([[x + 5.5, 305], [x + 18.5, 305], [x + 13, 315], [x, 315]], i < n ? (low ? A.AMBER : A.WHITE) : '#23262b');
        }
        cv.text('E', 38, 316, 16, low ? A.AMBER : A.DIM, { font: 'orbm', align: 'center', literal: true });
        cv.text('F', 222, 316, 16, A.DIM, { font: 'orbm', align: 'center', literal: true });
        if (low) A.pumpIcon(cv, 3, 298, A.AMBER);
    });

    const Rr = ps.right.p;
    Rr.cell('boostL', { x: 0, y: 0, w: 260, h: 36 }, 'x', (cv) => LBL(cv, 130, 28, 'BOOST PSI'));
    setFig(Rr, 'boost', t.right.boost, A.WHITE);
    if (Rr.gpu && Rr.gpu.boostBar) Rr.gpu.boostBar.u = barU(t.right.psi);

    const C = ps.centre.p;
    C.cell('unit', { x: 0, y: 0, w: 240, h: 34 }, t.centre.unit, (cv) => cv.text(t.centre.unit, 120, 24, 20, A.ORANGE, { font: 'orbm', align: 'center', literal: true, spacing: 5 }));
    setFig(C, 'speed', t.centre.speed, A.WHITE);
    setFig(C, 'gear', t.centre.gear, A.WHITE);

}

/** An atlas drawn larger than the kit's largest figures (110 px): the soft edges the enlarging gives made crisp again. */
function crisp(at, gain) {
    for (let i = 0; i < at.r8.length; i++) at.r8[i] = Math.max(0, Math.min(255, Math.round((at.r8[i] - 128) * gain + 128)));
    return at;
}

module.exports = { BOTTOM, CX, CY, R, BAND, SPAN, ARC, R_NUM, NEEDLE, angle, blocksLit, arcSpec, arcShader, arcShade, needleSprite, numeralAt, numeralOpacity,
    shadeBackground, PANELS, FIELDS, SPEED, SPEED_BASE, FIG, BAR, barU, draw, crisp };
