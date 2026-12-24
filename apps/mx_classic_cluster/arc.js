'use strict';
/**
 * arc.js - the "Arc" style: one tachometer in the middle of the cluster with the gear and the
 * speed inside it, and large digital readouts either side (oil and coolant left, boost and torque
 * right), a fuel bar with the range, the odometer, and a strip along the bottom with the outside
 * temperature, the drive mode and the intake air temperature.
 *
 * The tach's numerals grow as the needle comes up to them: each numeral is drawn ahead of time at
 * NL sizes (sprites), and a size change re-pastes that numeral's box into the face picture.
 *
 * Layers (cluster.js makes them; at most 7 of the 8 one app may have):
 *   back      the black panel over the stock cluster (cluster.js)
 *   dial      the tach face (numerals included), DW x DH
 *   dialFx    its moving parts as a shader (needles "Shader" only; else composited into dial)
 *   centre    gear and speed inside the tach
 *   left      oil, coolant, fuel bar, range
 *   right     boost, torque, odometer
 *   strip     outside temperature, drive mode, intake temperature
 *
 * Pixels only here: no head unit, no renderer.
 */
const F = require('./faces');
const { Canvas, A0, A1, pol } = F;
let fonts, rgba;
try { fonts = require('./kit/fonts'); ({ rgba } = require('./kit/canvas')); } catch (e) { fonts = require('../../kit/runtime/fonts'); ({ rgba } = require('../../kit/runtime/canvas')); }

const RAD = Math.PI / 180;
const DW = 720, DH = 600;                 // the dial image (nothing is drawn below DCY + 190)
const DCX = 360, DCY = 372;               // its pivot
const R = 300;                            // outer end of the ticks
const R_NUM = 226;                        // numerals
const R_INNER = 168;                      // the dark disc the gear sits on
const R_PROG = 182, W_PROG = 6;           // the lit rpm arc
const R_LIGHTS = 334, W_LIGHTS = 12;      // shift lights
const NEEDLE_IN = 176;                    // the needle starts here, outside the gear disc
const NL = 7;                             // numeral sizes
const NUM_SIZE = 44, NUM_GROW = 0.5;      // base size, and how much bigger at the needle
const NUM_BOX = 86;                       // each numeral's box (fits the largest size)
const NUM_REACH = 0.85;                   // the growth starts this many thousand rpm away

const NEEDLE_RED = [255, 38, 38];        // the needle and the lit rpm arc
const ORANGE_DIM = [200, 96, 22];          // the peak boost: present, never louder than the labels
const ORANGE = [255, 122, 26], WHITE = '#f5f6f8', DIM = '#7a8088', FAINT = '#34383e', RED = '#ee3c32';

/* where the layers sit on the 1920 x 720 panel */
/*
 * notch: the car has a driver camera on top of the cluster, in the middle (cars with Driving
 * Assistant Professional): it covers roughly x 740-1180, y 0-120 of the panel, the top of a
 * full-size tach. Then the tach and the gear inside it are drawn NOTCH_SCALE smaller (the same
 * pictures, stretched smaller by the renderer, bilinear) with the pivot NOTCH_CY down, which
 * clears the camera with the ticks and keeps the bottom clear of the strip.
 */
const NOTCH_SCALE = 1.04, NOTCH_CY = 466;  // 0.12.1: from the car's photo, the camera ends about y 147; the ticks now start at 154
/*
 * The bottom strip left open (setting bottomStrip, a test): other projects found that with the car's own
 * bottom bar uncovered the KOMBI leaves out its black boxes (Cluster Layouts, thatgrayg22; bimmer-lab
 * issue 5). Nothing of ours below STRIP_TOP where it is open (658: 660 clipped the tops of the drive mode
 * and gear letters there, Cluster Layouts' photos); GEAR_WINDOW is where the bar shows the drive mode and
 * gear. With the camera notch the tach is then OPEN_SCALE (a multiple of 1/25, as NOTCH_SCALE, so the
 * pre-loaded pieces land on whole pixels), its top ticks at y ~151 (the camera ends at ~147) and its
 * picture's rectangle, not only what it paints, ending at STRIP_TOP.
 */
const STRIP_TOP = 658, GEAR_WINDOW = [1196, 1424], OPEN_SCALE = 0.96, OPEN_CY = 439;
/*
 * Mode 'letter': only BMW's gear letter left uncovered, LETTER_WINDOW x LETTER_TOP-720 (80 x 60). On a G20 BMW draws
 * its black gear box (x 1406-1597, y 342-419) only while a layout covers that letter.
 * Nothing of ours is near it (the tach ends x ~1340, our bottom row x 1360), so the layout stays as it is: only
 * the background is cut at LETTER_TOP and the strip beside the window covered with the background's own bottom.
 */
const LETTER_TOP = 660, LETTER_WINDOW = [1380, 1460];
/** The tach made smaller and our own bottom row hidden (the wide-open test modes). */
const stripShrinks = (mode) => mode === 'open' || mode === 'gear' || mode === 'nogear';
/** The background cut above the strip (every mode but 'covered'). */
const stripOpen = (mode) => stripShrinks(mode) || mode === 'letter';
/** Where the background ends in a mode with the strip open. */
const stripTop = (mode) => (mode === 'letter' ? LETTER_TOP : STRIP_TOP);
/** The parts of the band y stripTop-720 we keep covered for a bottomStrip mode: [x0, x1] each. */
function stripCovers(mode) {
    if (mode === 'letter') return [[0, LETTER_WINDOW[0]], [LETTER_WINDOW[1], 1920]];
    if (mode === 'gear') return [[0, GEAR_WINDOW[0]], [GEAR_WINDOW[1], 1920]];
    if (mode === 'nogear') return [GEAR_WINDOW];
    return [];
}
function arcLayout(dy, notch, strip) {
    const open = notch && stripShrinks(strip);
    const y = dy || 0, k = open ? OPEN_SCALE : notch ? NOTCH_SCALE : 1, cy = y + (open ? OPEN_CY : notch ? NOTCH_CY : DCY);
    const sized = (w, h, px, py) => Object.assign({ x: Math.round(960 - px * k), y: Math.round(cy - py * k), w: Math.round(w * k), h: Math.round(h * k) },
        k !== 1 ? { iw: w, ih: h, sampling: 'bilinear' } : {});
    return {
        scale: k, cx: 960, cy,
        dial: sized(DW, DH, DCX, DCY),
        centre: sized(300, 300, 150, 150),
        left: { x: 50, y: y + 96, w: 540, h: 500 },
        right: { x: 1920 - 50 - 540, y: y + 96, w: 540, h: 500 },
        strip: { x: 560, y: y + 668, w: 800, h: 52 },
    };
}

const angleOf = (v, max) => F.angleOf(v, 0, max);
const tint = (c, k, add) => c.map((v) => Math.round(v * k + add)).concat([255]);

/** The tach face without its numerals. opts: { redline, max } */
function arcFace(opts) {
    const max = opts.max || 8000, red = opts.redline || 7000;
    const cv = new Canvas(DW, DH);
    cv.clear([0, 0, 0, 0]);
    // the backdrop follows the sweep: open at the bottom, clear of the strip below
    cv.arc(DCX, DCY, 0, R + 18, A0 - 10, A1 + 10, '#0c0e11');
    // the bezel (0.16.2, was a faint grey line): a thin bright rim, brightest at the top left as if lit from there,
    // with a fine black line inside it
    cv.arc(DCX, DCY, R + 13, R + 15, A0 - 6, A1 + 6, '#000000');
    cv.arc(DCX, DCY, R + BEZEL.r0, R + BEZEL.r1, -BEZEL.a, BEZEL.a, '#ffffff', { ramp: bezelRamp() });
    // shift lights, unlit: 10 segments over the 2000 rpm below the redline, each a dark tint of its colour
    const l0 = angleOf(red - 2000, max), l1 = angleOf(red, max), st = (l1 - l0) / 10;
    for (let i = 0; i < 10; i++) {
        const c = i < 4 ? [40, 220, 90] : i < 7 ? [255, 200, 30] : [255, 40, 40];
        cv.arc(DCX, DCY, R_LIGHTS - W_LIGHTS / 2, R_LIGHTS + W_LIGHTS / 2, l0 + i * st + 0.8, l0 + (i + 1) * st - 0.8, tint(c, 0.16, 14));
    }
    // ticks every 100 rpm, longer every 500 and 1000; red from the redline
    for (let v = 0; v <= max; v += 100) {
        const a = angleOf(v, max), major = v % 1000 === 0, half = v % 500 === 0;
        const c = v >= red ? RED : major ? WHITE : DIM;
        tick(cv, a, R - (major ? 34 : half ? 22 : 12), R, major ? 5 : half ? 3 : 2, c);
    }
    cv.arc(DCX, DCY, R - 8, R, angleOf(red, max), A1, '#c8281f');
    // the track the lit arc runs in, and the disc under the gear
    cv.arc(DCX, DCY, R_PROG - W_PROG / 2, R_PROG + W_PROG / 2, A0, A1, '#1c1e22');
    cv.arc(DCX, DCY, 0, R_INNER, 0, 360, '#090a0c');
    // (0.15.7: no "x1000 RPM" label)
    return cv;
}

/* the tach's bezel: radii past R, its half-span (degrees), its grey at angle a (light from the top left) */
const BEZEL = { r0: 18.5, r1: 21, a: 128 };
function bezelGrey(a) {
    const c = Math.max(0, Math.cos((a + 40) * 1.2 * RAD)), k = 0.35 + 0.65 * c * c;
    const v = Math.round(70 + 175 * k);
    return [v, v, v, 255];
}
function bezelRamp() { return Array.from({ length: 65 }, (_, i) => bezelGrey(-BEZEL.a + 2 * BEZEL.a * i / 64)); }

function tick(cv, a, r0, r1, w, c) {
    const [xa, ya] = pol(DCX, DCY, r0, a), [xb, yb] = pol(DCX, DCY, r1, a);
    const nx = Math.cos(a * RAD) * w / 2, ny = Math.sin(a * RAD) * w / 2;
    cv.convex([[xa - nx, ya - ny], [xb - nx, yb - ny], [xb + nx, yb + ny], [xa + nx, ya + ny]], c);
}

/**
 * The numerals: [{ n, box: {x, y, w, h} in dial pixels, sprites: [Canvas x NL] }], sprite k drawn
 * at NUM_SIZE * (1 + NUM_GROW * k / (NL - 1)), centred in the box.
 */
function numerals(opts) {
    const max = opts.max || 8000, red = opts.redline || 7000, out = [];
    for (let n = 0; n * 1000 <= max; n++) {
        const [x, y] = pol(DCX, DCY, R_NUM, angleOf(n * 1000, max));
        const box = { x: Math.round(x - NUM_BOX / 2), y: Math.round(y - NUM_BOX / 2), w: NUM_BOX, h: NUM_BOX };
        const sprites = [];
        for (let k = 0; k < NL; k++) {
            const size = NUM_SIZE * (1 + NUM_GROW * k / (NL - 1));
            const cv = new Canvas(NUM_BOX, NUM_BOX);
            cv.clear([0, 0, 0, 0]);
            cv.text(String(n), NUM_BOX / 2, NUM_BOX / 2 + size * 0.36, size, n * 1000 >= red ? RED : WHITE, { font: 'orb', align: 'center', literal: true });
            sprites.push(cv);
        }
        // each size's ink, in box pixels: a size change sends only the union of the old and new ink
        const ink = sprites.map((cv) => {
            let x0 = cv.w, y0 = cv.h, x1 = -1, y1 = -1;
            for (let y = 0; y < cv.h; y++) for (let x = 0; x < cv.w; x++) if (cv.d[(y * cv.w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
            return x1 < 0 ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
        });
        out.push({ n, box, sprites, ink });
    }
    return out;
}

/** Each numeral's size (0 .. NL-1) with the needle at `rpm`: largest at the needle, eased. */
function numeralLevels(rpm, count) {
    const v = (rpm > 0 ? rpm : 0) / 1000, out = [];
    for (let n = 0; n < count; n++) {
        let t = 1 - Math.abs(v - n) / NUM_REACH;
        t = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
        out.push(Math.round(t * (NL - 1)));
    }
    return out;
}

/**
 * Paste numeral `num` at size `k` into `face` (its box restored from `base` first). Returns the
 * rectangle (dial pixels) that changed coming from size `from`: the union of the two sizes' ink.
 */
function pasteNumeral(face, base, num, k, from) {
    const q = num.box;
    for (let y = q.y; y < q.y + q.h; y++) {
        if (y < 0 || y >= face.h) continue;
        const x0 = Math.max(0, q.x), x1 = Math.min(face.w, q.x + q.w), i = (y * face.w + x0) * 4;
        face.d.set(base.d.subarray(i, i + (x1 - x0) * 4), i);
    }
    face.blit(num.sprites[k], q.x, q.y);
    if (from == null) return q;
    const a = num.ink[k], b = num.ink[from];
    if (!a.w) return b.w ? { x: q.x + b.x, y: q.y + b.y, w: b.w, h: b.h } : { x: q.x, y: q.y, w: 1, h: 1 };
    if (!b.w) return { x: q.x + a.x, y: q.y + a.y, w: a.w, h: a.h };
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    return { x: q.x + x0, y: q.y + y0, w: Math.max(a.x + a.w, b.x + b.w) - x0, h: Math.max(a.y + a.h, b.y + b.h) - y0 };
}

/** The face with every numeral at its size. */
function faceWith(base, nums, levels) {
    const cv = new Canvas(DW, DH);
    cv.d.set(base.d);
    nums.forEach((num, i) => cv.blit(num.sprites[levels[i] || 0], num.box.x, num.box.y));
    return cv;
}

/*
 * Drive-mode colours (0.17.0): the needle and the lit rpm arc take the colour of the drive mode, as BMW's own cluster
 * does: Sport and Sport Plus red (as before), Comfort orange, Eco Pro blue; any other mode (Adaptive, none) red. The
 * mode's name in the bottom row takes it too. The scale's red (redline ticks, 7 and 8) and the shift lights don't
 * change. Each theme: the needle's "glass" (core, fill, edge, hi) and the text's colour.
 */
const THEMES = {
    red: { core: NEEDLE_RED, fill: [200, 20, 20], edge: [255, 150, 140], hi: [255, 170, 170], text: [255, 64, 52] },
    orange: { core: [232, 92, 8], fill: [168, 58, 4], edge: [255, 172, 110], hi: [255, 188, 136], text: [236, 98, 16] },   // 0.17.1: darker
    blue: { core: [38, 140, 255], fill: [18, 78, 212], edge: [150, 200, 255], hi: [176, 214, 255], text: [74, 156, 255] },
};
/**
 * A background in a theme's colour (0.18.0): each pixel's red beyond its other channels (the glow, the grid's lines)
 * becomes the theme's colour at the same strength; the rest (the near-black greys) stays. Red: the picture itself.
 */
function tintBackground(cv, theme) {
    const T = THEMES[theme];
    if (!T || theme === 'red') return cv;
    const m = Math.max(...T.core), c = T.core.map((v) => v / m), out = new Canvas(cv.w, cv.h), d = out.d;
    d.set(cv.d);
    for (let i = 0; i < d.length; i += 4) {
        const e = d[i] - Math.max(d[i + 1], d[i + 2]);
        if (e <= 0) continue;
        d[i] = Math.min(255, Math.round(d[i] - e + e * c[0]));
        d[i + 1] = Math.min(255, Math.round(d[i + 1] + e * c[1]));
        d[i + 2] = Math.min(255, Math.round(d[i + 2] + e * c[2]));
    }
    return out;
}
/** The theme for a drive mode's name ('Eco Pro', 'Comfort Plus', ...). */
function themeOf(mode) {
    const m = String(mode || '').toLowerCase();
    return /^eco/.test(m) ? 'blue' : /^comfort/.test(m) ? 'orange' : 'red';
}

/** The moving parts for fx.js: the needle (starting outside the gear disc), the lit arc, the shift lights. opts.theme: THEMES' key. */
function arcFx(opts) {
    const max = opts.max || 8000, red = opts.redline || 7000, T = THEMES[opts.theme] || THEMES.red;
    return {
        id: 'arc-rpm', w: DW, h: DH, cx: DCX, cy: DCY, max, redline: red,
        // "red glass": a pale pink outline round a see-through red middle, a red glow
        main: { shape: 'hollow', len: R - 4, tail: -NEEDLE_IN, inner: NEEDLE_IN, wid: 20, ow: 2.5, glowR: 6, glowA: 0.25, fillA: 0.55,
            col: { edge: T.edge, fill: T.fill, glow: T.core, core: T.core, hi: T.hi } },
        subs: [], hub: null, subHub: null,
        ring: { r: R_PROG, w: W_PROG, a0: A0, a1: A1, aRed: A1 + 1, lit: T.core, red: T.core },
        lights: { r: R_LIGHTS, w: W_LIGHTS, n: 10, a0: angleOf(red - 2000, max), a1: angleOf(red, max), gap: 0.8,
            green: 4, yellow: 7, cGreen: [40, 220, 90], cYellow: [255, 200, 30], cRed: [255, 40, 40], cDim: [60, 16, 16] },
    };
}

/* ---------- the background: a red perspective grid under the dials ---------- */
const BG_W = 960, BG_H = 360;             // drawn at half size; cluster-render stretches it (bilinear) to 1920 x 720

/**
 * The "horizon grid": a floor of red lines from a horizon just below the middle, fading out towards
 * the horizon, with a dim red glow along it. Drawn at half size (BG_W x BG_H, 1.4 MB instead of
 * 5.5 MB of cluster-render's shared 16 MB); the renderer's bilinear stretch softens the lines a little.
 * Each pixel works out its distance to the nearest line, so the lines are anti-aliased.
 */
function gridBackground() {
    const cv = new Canvas(BG_W, BG_H), d = cv.d;
    const cx = BG_W / 2, hz = 215, depth = 245, rows = 21;
    // the horizontal lines: their y and brightness (closer = lower and brighter)
    const hl = [];
    for (let k = 1; k <= rows; k++) hl.push({ y: hz + (BG_H - hz) * Math.pow(k / rows, 2.2), a: Math.pow(k / rows, 0.8) });
    for (let y = 0; y < BG_H; y++) {
        const py = y + 0.5;
        const fade = py <= hz ? 0 : Math.min(1, (py - hz) / 110);
        let hr = 0;
        for (const l of hl) { const c = 1.2 - Math.abs(py - l.y); if (c > 0) hr = Math.max(hr, Math.min(1, c) * l.a); }
        const spacing = 5 + 65 * (py - hz) / depth;            // the converging lines' spacing at this row
        for (let x = 0; x < BG_W; x++) {
            const px = x + 0.5, i = (y * BG_W + x) * 4;
            // glow along the horizon, wide and flat
            const gd = Math.hypot((px - cx) / 2.5, py - hz) / 250;
            let g = gd < 1 ? (1 - gd) * (1 - gd) * (3 - 2 * (1 - gd)) * 0.6 : 0;
            let r = 60 * g, gr = 6 * g, b = 6 * g;
            if (fade > 0) {
                const t = (px - cx) / spacing, dist = Math.abs(t - Math.round(t)) * spacing;
                const v = Math.max(0, Math.min(1, 1.1 - dist)) * 0.75;
                const h = hr;
                r += fade * Math.max(120 * h, 90 * v); gr += fade * Math.max(10 * h, 8 * v); b += fade * Math.max(12 * h, 10 * v);
            }
            d[i] = r > 255 ? 255 : r; d[i + 1] = gr; d[i + 2] = b; d[i + 3] = 255;
        }
    }
    return cv;
}

/** A half-size background from a function of the pixel centre -> [r, g, b] (opaque). */
function fieldBackground(fn) {
    const cv = new Canvas(BG_W, BG_H), d = cv.d;
    for (let y = 0; y < BG_H; y++) for (let x = 0; x < BG_W; x++) {
        const c = fn(x + 0.5, y + 0.5), i = (y * BG_W + x) * 4;
        d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    return cv;
}
const smooth = (t) => { const u = t <= 0 ? 0 : t >= 1 ? 1 : t; return u * u * (3 - 2 * u); };

/** "Dusk": a deep red rising from the bottom edge into black, strongest in the middle. */
function duskBackground() {
    const cx = BG_W / 2;
    return fieldBackground((x, y) => {
        const t = Math.pow(smooth((y - 150) / 210), 1.6) * (0.55 + 0.45 * smooth(1 - Math.abs(x - cx) / 700));
        return [4 + 80 * t, 4 + 8 * t, 5 + 10 * t];
    });
}

/** The arc style's backgrounds by their setting's value; the first is the default. */
/*
 * "Dusk from the top": Dusk upside down, the red coming down from the top edge and pure black (0, 0, 0) along the
 * bottom, where BMW draws its seat-belt light and gear letter on black backings over us: on black they don't show.
 */
function duskTopBackground() {
    const cx = BG_W / 2;
    return fieldBackground((x, y) => {
        const t = Math.pow(smooth(((BG_H - y) - 150) / 210), 1.6) * (0.55 + 0.45 * smooth(1 - Math.abs(x - cx) / 700));
        const k = Math.min(1, t * 12);           // Dusk's dark base (4, 4, 5) fades to pure black where the red ends
        return [4 * k + 80 * t, 4 * k + 8 * t, 5 * k + 10 * t];
    });
}

/*
 * "Speed streaks" (0.22.0): thin red diagonal streaks across the upper half, each fading out at both ends, on pure
 * black, and nothing but black along the bottom. The same picture every time (its own number sequence). Held back
 * behind the readouts at the sides, so their figures stay the brightest thing there. All sizes in half-size pixels.
 */
const STREAKS = 46, STREAK_DIR = [0.952, -0.306];                          // rising to the right, about 18 degrees
const STREAK_CALM = [{ x: 160, y: 172, rx: 125, ry: 130 }, { x: 800, y: 172, rx: 125, ry: 130 }];
function streaksBackground() {
    const e = new Float32Array(BG_W * BG_H), ux = STREAK_DIR[0], uy = STREAK_DIR[1];
    let seed = 20;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let k = 0; k < STREAKS; k++) {
        const x0 = -150 + 1080 * rnd(), y0 = 10 + 225 * rnd(), len = 80 + 250 * rnd(), wide = rnd();
        const half = wide > 0.85 ? 1.5 : wide > 0.5 ? 0.9 : 0.55, lum = 0.25 + 0.7 * rnd(), reach = half + 1;
        const xa = Math.max(0, Math.floor(x0 - reach)), xb = Math.min(BG_W - 1, Math.ceil(x0 + len * ux + reach));
        for (let x = xa; x <= xb; x++) {
            const mid = y0 + (x - x0) * uy / ux, ya = Math.max(0, Math.floor(mid - reach * 1.4)), yb = Math.min(BG_H - 1, Math.ceil(mid + reach * 1.4));
            for (let y = ya; y <= yb; y++) {
                const px = x + 0.5 - x0, py = y + 0.5 - y0, along = (px * ux + py * uy) / len;
                if (along <= 0 || along >= 1) continue;
                const cover = Math.max(0, Math.min(1, half + 0.5 - Math.abs(py * ux - px * uy)));
                const v = lum * cover * Math.pow(Math.sin(Math.PI * along), 1.4), i = y * BG_W + x;
                if (v > e[i]) e[i] = v;
            }
        }
    }
    return fieldBackground((x, y) => {
        let t = e[(y | 0) * BG_W + (x | 0)];
        if (t <= 0) return [0, 0, 0];
        t *= 1 - smooth((y - 120) / 125);
        for (const q of STREAK_CALM) t *= 1 - 0.62 * smooth(1.6 - 1.6 * Math.hypot((x - q.x) / q.rx, (y - q.y) / q.ry));
        return [255 * t, 26 * t, 34 * t];
    });
}

const BACKGROUNDS = { dusk: duskBackground, duskTop: duskTopBackground, streaks: streaksBackground, grid: gridBackground };      // 0.15.1: Graphite and Twin glow gone
function background(kind) { return (BACKGROUNDS[kind] || duskBackground)(); }
/**
 * A background for a layout that leaves BMW's bottom bar uncovered (0.22.0): black by the time it reaches the bar
 * (STRIP_TOP), so the two join without an edge. Dusk and the grid, brightest along the bottom, are drawn in to end
 * there first, so their glow is not lost with the strip.
 */
function openBackground(bg, kind) {
    const cv = new Canvas(bg.w, bg.h), row = bg.w * 4, k = 720 / bg.h, end = STRIP_TOP / k;
    const drawnIn = kind !== 'duskTop' && kind !== 'streaks';
    for (let y = 0; y < bg.h; y++) {
        const sy = drawnIn ? Math.min(bg.h - 1, (y + 0.5) * bg.h / end - 0.5) : y, y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(bg.h - 1, y0 + 1), f = Math.max(0, sy - y0);
        const e = Math.max(0, Math.min(1, ((y + 0.5) * k - (STRIP_TOP - 90)) / 75)), m = 1 - e * e * (3 - 2 * e);
        for (let i = 0; i < row; i += 4) {
            for (let c = 0; c < 3; c++) cv.d[y * row + i + c] = Math.round((bg.d[y0 * row + i + c] * (1 - f) + bg.d[y1 * row + i + c] * f) * m);
            cv.d[y * row + i + 3] = 255;
        }
    }
    return cv;
}

/**
 * The needle alone, pointing straight up, for the "rotating layer" mode: the renderer turns this
 * layer about the dial's pivot, so moving the needle costs one small message and no pixels. The
 * picture is the same as the composited needle (fx.js draws it). Returns { cv, w, h, px, py }:
 * the pivot (px, py) is at the bottom centre of the image.
 */
function needleSprite(o) {
    const FX = require('./fx');
    const m = arcFx(o).main, half = Math.ceil(m.wid / 2 + 18), h = m.len + 3 + 18;
    const spec = { id: 'arc-needle', w: half * 2, h, cx: half, cy: h, main: m, subs: [], hub: null, ring: null, lights: null };
    const cv = new Canvas(half * 2, h).clear([0, 0, 0, 0]), clear = new Uint8Array(cv.d.length);
    FX.compose(spec, { a: 0, b: 0, c: 0, lv: 0 }, clear, cv.d, [{ x: 0, y: 0, w: half * 2, h }]);
    return { cv, w: half * 2, h, px: half, py: h };
}

/* ---------- the readout panels: cells redrawn one at a time, only their rectangles sent ---------- */

class Panel {
    constructor(w, h) { this.cv = new Canvas(w, h).clear([0, 0, 0, 0]); this.sig = {}; this.rects = []; this.whole = true; this.at = {}; }
    /**
     * Draw cell `key` (rectangle q) with draw(cv) when its signature changed. Its drawing first clears q, so no two
     * cells may overlap: a cell cleared over another's corner would leave it cut until that one changes (the MPH
     * under the speed, before 0.18.1). this.at keeps each cell's rectangle (the self-check tests them).
     */
    cell(key, q, sig, draw) {
        this.at[key] = q;
        if (this.sig[key] === sig) return;
        this.sig[key] = sig;
        clearRect(this.cv, q);
        draw(this.cv);
        if (!this.whole) this.rects.push(q);
    }
    /** What to send: { whole: true } the first time, else the changed rectangles (then forgotten). */
    take() {
        if (this.whole) { this.whole = false; this.rects = []; return { whole: true }; }
        const r = this.rects; this.rects = [];
        return { rects: r };
    }
}
function clearRect(cv, q) {
    for (let y = Math.max(0, q.y); y < Math.min(cv.h, q.y + q.h); y++) {
        const x0 = Math.max(0, q.x), x1 = Math.min(cv.w, q.x + q.w);
        cv.d.fill(0, (y * cv.w + x0) * 4, (y * cv.w + x1) * 4);
    }
}

const LBL = (cv, x, y, s) => cv.text(s, x, y, 18, DIM, { font: 'orbm', align: 'center', literal: true, spacing: 5 });
/**
 * Figures in fixed slots ("tabular"): every figure and dash is as wide as the widest figure, a point
 * as wide as a point, so a change of one digit redraws and sends only that digit's slot (about a
 * sixth of the value), and the figures don't shift sideways as they change. The layout - how many
 * slots of which kind, the unit, the colour - is centred on x; when it changes (99 -> 100, '--' ->
 * a value, a warning colour) the whole cell q is drawn again.
 */
const FIG_W = {};
function figW(cv, size) {
    if (!FIG_W[size]) FIG_W[size] = Math.ceil(Math.max(...'0123456789-'.split('').map((c) => cv.textWidth(c, size, { font: 'orb', literal: true }))));
    return FIG_W[size];
}
function tabular(p, key, q, x, base, val, size, col, unit) {
    if (p.gpu && p.gpu[key]) return gpuTabular(p, key, q, x, base, val, size, col, unit);
    const cv = p.cv, str = String(val), chars = [...str];
    const dw = figW(cv, size), pw = Math.ceil(cv.textWidth('.', size, { font: 'orb', literal: true }));
    const widths = chars.map((c) => (c === '.' ? pw : dw));
    const uw = unit ? Math.ceil(cv.textWidth(unit, 22, { font: 'orbm', literal: true })) : 0;
    const total = widths.reduce((t, w) => t + w, 0) + (unit ? 12 + uw : 0);
    const layout = chars.map((c) => (c === '.' ? '.' : 'd')).join('') + '|' + unit + '|' + col;
    if (p.at) p.at[key] = q;
    if (p.sig[key] !== layout) {
        p.sig[key] = layout;
        clearRect(cv, q);
        if (!p.whole) p.rects.push(q);
        Object.keys(p.sig).forEach((k) => { if (k.indexOf(key + '#') === 0) delete p.sig[k]; });
    }
    let xx = Math.round(x - total / 2);
    chars.forEach((c, i) => {
        const r = { x: xx, y: q.y, w: widths[i], h: q.h };
        p.cell(key + '#' + i, r, c, (g) => g.text(c, r.x + r.w / 2, base, size, col, { font: 'orb', align: 'center', literal: true }));
        xx += widths[i];
    });
    if (unit) p.cell(key + '#u', { x: xx, y: q.y, w: 12 + uw, h: q.h }, unit, (g) => g.text(unit, xx + 12, base, 22, DIM, { font: 'orbm', literal: true }));
}

/**
 * tabular() for a value the GPU draws (pre-loaded mode: an effect layer over cell q, preload.js):
 * only the unit is drawn here, where tabular() would put it; the figures are left in
 * p.gpu[key] ({ text, col, cx (centre, cell pixels), unitW }) for cluster.js to send as uniforms.
 */
function gpuTabular(p, key, q, x, base, val, size, col, unit) {
    const cv = p.cv, str = String(val), chars = [...str], G = p.gpu[key];
    if (p.at) p.at[key] = q;
    const dw = figW(cv, size), uw = unit ? Math.ceil(cv.textWidth(unit, 22, { font: 'orbm', literal: true })) : 0;
    const total = chars.length * dw + (unit ? 12 + uw : 0), xx = Math.round(x - total / 2) + chars.length * dw;
    // the unit moves only when the figures' count does; then only its old and new place are sent
    const ur = unit ? { x: xx, y: base - 22, w: 12 + uw + 2, h: 28 } : null, sig = unit + '|' + (ur ? ur.x : '');
    if (G.unitSig !== sig) {
        if (G.unitRect) { clearRect(cv, G.unitRect); if (!p.whole) p.rects.push(G.unitRect); }
        if (ur) { clearRect(cv, ur); cv.text(unit, xx + 12, base, 22, DIM, { font: 'orbm', literal: true }); if (!p.whole) p.rects.push(ur); }
        G.unitSig = sig; G.unitRect = ur;
    }
    G.text = str; G.col = col; G.cx = x - q.x; G.unitW = uw;
}

/* rows of a side panel (panel pixels) */
// value cells: just the figures' box (96 px figures stand ~70 px above the baseline), so a change
// sends ~130 KB, not the whole row
const ROW = { l1: 46, v1: { x: 60, y: 80, w: 420, h: 84 }, b1: 156, l2: 226, v2: { x: 60, y: 260, w: 420, h: 84 }, b2: 336,
    bar: { x: 140, y: 410, w: 260 }, foot: { x: 0, y: 436, w: 540, h: 56 }, fb: 476 };

/** Oil / coolant / fuel / intake. v: { oil, cool, intake (strings), oilWarn, coolWarn, tu ('°F'), fuel (0..1|null), lowFuel }
 * (0.22.0: no range, BMW's own bottom bar shows it; the intake temperature, which it doesn't, moved here from our row) */
/* oil and coolant figures: 20 % smaller than boost's 96 (0.15.4), on the same baselines */
const TEMP_FIG = 77;

function drawLeft(p, v) {
    const X = 270;
    p.cell('lbl', { x: 0, y: 0, w: 540, h: 60 }, 'x', (cv) => LBL(cv, X, ROW.l1, 'OIL'));
    tabular(p, 'oil', ROW.v1, X, ROW.b1, v.oil, TEMP_FIG, v.oilWarn ? ORANGE : WHITE, v.tu);
    p.cell('lbl2', { x: 0, y: 196, w: 540, h: 40 }, 'x', (cv) => LBL(cv, X, ROW.l2, 'COOLANT'));
    tabular(p, 'cool', ROW.v2, X, ROW.b2, v.cool, TEMP_FIG, v.coolWarn ? ORANGE : WHITE, v.tu);
    const fb = v.fuel == null ? -1 : Math.round(Math.max(0, Math.min(1, v.fuel)) * 40), low = !!v.lowFuel;
    p.cell('bar', { x: 60, y: ROW.bar.y - 8, w: 390, h: 26 }, fb + '|' + low, (cv) => {
        const b = ROW.bar;
        cv.roundRect(b.x, b.y, b.w, 10, 5, '#1e2126');
        if (fb >= 0) cv.roundRect(b.x, b.y, Math.max(10, b.w * fb / 40), 10, 5, low ? AMBER : fb <= 5 ? ORANGE : WHITE);
        for (let k = 1; k < 4; k++) cv.fillRect(b.x + b.w * k / 4 - 1.5, b.y - 2, 3, 14, '#000000');
        cv.text('E', b.x - 16, b.y + 11, 18, low ? AMBER : DIM, { font: 'orbm', align: 'right', literal: true });
        cv.text('F', b.x + b.w + 16, b.y + 11, 18, DIM, { font: 'orbm', literal: true });
        if (low) pumpIcon(cv, 70, b.y - 7, AMBER);          // low fuel: a pump before E
    });
    p.cell('intake', ROW.foot, v.intake, (cv) => {
        const val = String(v.intake == null ? '--' : v.intake), a = { font: 'orbm', literal: true, spacing: 3 }, b = { font: 'orb', literal: true };
        const lw = cv.textWidth('INTAKE', 15, a), x0 = Math.round(X - (lw + 12 + cv.textWidth(val, 24, b)) / 2);
        cv.text('INTAKE', x0, ROW.fb - 1, 15, DIM, a);
        cv.text(val, x0 + lw + 12, ROW.fb, 24, WHITE, b);
    });
}

/*
 * Warning states (0.18.1), which the stock cluster shows and this one hides: low fuel (the range under 40 miles,
 * 64 km, or without a range the tank under a tenth): the fuel bar and E amber with a pump icon; ice (outside
 * 3 °C / 37 °F or colder, as BMW's own warning): the outside temperature ice blue with a snowflake.
 */
const AMBER = [255, 170, 20], ICE = [120, 200, 255];
const LOW_RANGE_KM = 64.4, ICE_C = 3;
/** A fuel pump, 26 x 24 px, its top left at (x, y). */
function pumpIcon(cv, x, y, col) {
    cv.strokeRoundRect(x + 1, y + 1, 15, 22, 2, 2.5, col);
    cv.fillRect(x + 4, y + 5, 9, 6, col);
    cv.fillRect(x - 1, y + 21.5, 19, 2.5, col);
    cv.polyline([[x + 16, y + 7], [x + 21, y + 11], [x + 21, y + 19], [x + 24, y + 19], [x + 24, y + 5], [x + 21, y + 2]], 2.2, col);
}
/** A snowflake of radius r centred on (x, y): three bars, a V at each end's two thirds. */
function flakeIcon(cv, x, y, r, col) {
    for (let k = 0; k < 6; k++) {
        const a = k * Math.PI / 3, sx = Math.sin(a), cy = Math.cos(a);
        cv.line(x, y, x + r * sx, y - r * cy, 2, col);
        const px = x + r * 0.62 * sx, py = y - r * 0.62 * cy;
        for (const d of [0.7, -0.7]) cv.line(px, py, px + r * 0.38 * Math.sin(a + d), py - r * 0.38 * Math.cos(a + d), 1.8, col);
    }
}

/** Boost / torque / odometer. v: { boost, torque (strings), tq ('LB-FT'), odo, peak ('PEAK 19' or '') } */
/*
 * With the torque readout off, boost (label, figures, PSI, peak) sits BOOST_DROP lower. BMW's black gear box, when
 * it shows, is at x 1406-1597, y 342-419 (measured on a G20): x 76-267, y 246-323 in this
 * panel (at 1330, 96). The figures' area then ends at y 212, 34 above it. With torque on, boost stays where it was.
 */
const BOOST_DROP = 48;
/** Where boost's figures go: their area (the GPU readout's layer) and baseline. */
function boostRow(torqueOn) {
    const d = torqueOn ? 0 : BOOST_DROP;
    return { v: Object.assign({}, ROW.v1, { y: ROW.v1.y + d }), b: ROW.b1 + d, l: ROW.l1 + d, d };
}

/*
 * Boost as a bar (setting boostStyle 'bar', 0.16.0): the label on the left, the figures and PSI on the right of one
 * line, under them a bar of n slanted segments over 0-max psi (red from spec.hot: 21 psi), the drive's peak an orange marker
 * over it, the scale's ends and "PEAK n" under it. All of it above y 200 of the panel, clear of BMW's gear box (y 246
 * on). Panel pixels; the bar's layer is q, spec what its shader (preload.js segbarShader) draws in that layer.
 */
const BOOST_BAR = (() => {
    const x0 = 70, x1 = 500, n = 25, max = 25;    // 0.16.1: to 25 psi, a segment a psi
    const q = { x: x0 - 8, y: 124, w: x1 - x0 + 16, h: 40 };
    const spec = { w: q.w, h: q.h, x0: 8, bw: x1 - x0, by: 22, bh: 14, n, gap: 4, skew: 4 / 14, hot: 0.84, mk: 14, mh: 12,
        on: [245, 246, 248], off: [44, 46, 52], red: [238, 60, 50], redOff: [92, 24, 22], mark: ORANGE };
    return { x0, x1, n, max, q, spec, lblBase: 118, base: 124, val: { x: 220, y: 66, w: 240, h: 62 }, size: 60, scaleBase: 186,
        band: { y: 90, h: 106 } };
})();
/** The bar's uniform for a boost (psi or null) and peak (psi, 0 or null): [lit to (0..1, whole segments), peak (0..1 or -1)]. */
function boostBarU(psi, peak) {
    const B = BOOST_BAR, fr = psi == null || !isFinite(psi) ? 0 : Math.max(0, Math.min(1, Math.round(psi / B.max * B.n) / B.n));
    const pk = peak >= 1 ? Math.max(0, Math.min(1, peak / B.max)) : -1;
    return [fr, Math.round(pk * 1000) / 1000];
}
/** The bar drawn into a canvas at (ox, oy) (no GPU: the fallback drawing), from its shader's twin. */
function drawBoostBar(cv, ox, oy, u) {
    const S = BOOST_BAR.spec, PL = require('./preload');
    for (let y = 0; y < S.h; y++) for (let x = 0; x < S.w; x++) {
        const c = PL.segbarShade(S, u, x + 0.5, y + 0.5);
        if (c[3] <= 0) continue;
        const i = ((oy + y) * cv.w + ox + x) * 4;
        cv.d[i] = c[0]; cv.d[i + 1] = c[1]; cv.d[i + 2] = c[2]; cv.d[i + 3] = Math.round(c[3]);
    }
}

function drawRightBar(p, v) {
    const B = BOOST_BAR;
    p.cell('lbl', { x: 0, y: 96, w: 200, h: 30 }, 'bar', (cv) => cv.text('BOOST', B.x0, B.lblBase, 18, DIM, { font: 'orbm', literal: true, spacing: 5 }));
    // the figures and PSI end at x1 whatever their count: the centre tabular() takes, from their width
    const dw = figW(p.cv, B.size), uw = Math.ceil(p.cv.textWidth('PSI', 22, { font: 'orbm', literal: true }));
    const n = [...String(v.boost)].length, cx = B.x1 - (n * dw + 12 + uw) / 2;
    tabular(p, 'boost', B.val, cx, B.base, v.boost, B.size, WHITE, 'PSI');
    const u = boostBarU(v.psi, v.peakPsi);
    if (p.gpu && p.gpu.boostBar) p.gpu.boostBar.u = u;
    else p.cell('bar', B.q, u.join(' '), (cv) => drawBoostBar(cv, B.q.x, B.q.y, u));
    p.cell('scale', { x: 40, y: 168, w: 480, h: 26 }, (v.peak || '') + '|' + u[1], (cv) => {
        const o = { font: 'orbm', literal: true, spacing: 2 };
        cv.text('0', B.x0, B.scaleBase, 13, DIM, o);
        cv.text(B.max + ' PSI', B.x1, B.scaleBase, 13, DIM, Object.assign({ align: 'right' }, o));
        if (v.peak && u[1] >= 0) {
            const at = Math.max(B.x0 + 90, Math.min(B.x1 - 110, B.x0 + (B.x1 - B.x0) * u[1]));
            cv.text(v.peak, at, B.scaleBase, 13, ORANGE_DIM, Object.assign({ align: 'center' }, o));
        }
    });
    p.cell('odoL', { x: 0, y: 396, w: 540, h: 36 }, 'x', (cv) => LBL(cv, 270, 420, 'ODOMETER'));
    p.cell('odo', ROW.foot, v.odo, (cv) => cv.text(v.odo, 270, ROW.fb, 26, WHITE, { font: 'orb', align: 'center', literal: true }));
}

function drawRight(p, v) {
    if (v.bar) return drawRightBar(p, v);
    const X = 270, B = boostRow(v.torque != null), d = B.d;
    p.cell('lbl', { x: 140, y: 20 + d, w: 220, h: 36 }, 'x', (cv) => LBL(cv, X, B.l, 'BOOST'));     // clear of the peak's cell (0.18.1)
    tabular(p, 'boost', B.v, X, B.b, v.boost, 96, WHITE, 'PSI');
    // the drive's peak boost, small and dim on the label's line, right of it; nothing until there is one
    p.cell('peak', { x: 360, y: 26 + d, w: 170, h: 28 }, v.peak || '', (cv) => { if (v.peak) cv.text(v.peak, 372, 46 + d, 16, ORANGE_DIM, { font: 'orbm', literal: true, spacing: 3 }); });
    // torque null: its readout is off (setting torqueShow); its place stays empty
    if (v.torque != null) {
        p.cell('lbl2', { x: 0, y: 196, w: 540, h: 40 }, 'x', (cv) => LBL(cv, X, ROW.l2, 'TORQUE'));
        tabular(p, 'torque', ROW.v2, X, ROW.b2, v.torque, 96, WHITE, v.tq);
    }
    p.cell('odoL', { x: 0, y: 396, w: 540, h: 36 }, 'x', (cv) => LBL(cv, X, 420, 'ODOMETER'));
    p.cell('odo', ROW.foot, v.odo, (cv) => cv.text(v.odo, X, ROW.fb, 26, WHITE, { font: 'orb', align: 'center', literal: true }));
}

/** The bottom strip. v: { outside, mode, intake (strings) } */
function drawStrip(p, v) {
    // 0.12.0: smaller (20 px, was 26) and the drive mode's cell wider (360 px), so "SPORT PLUS" fits;
    // a mode name that still wouldn't is drawn smaller rather than cut
    // (0.15.7: no grey rule above the row)
    p.cell('out', { x: 0, y: 8, w: 220, h: 44 }, v.outside + '|' + !!v.ice, (cv) => {
        if (!v.ice) return cv.text(v.outside, 110, 38, 20, WHITE, { font: 'orb', align: 'center', literal: true });
        const tw = cv.textWidth(v.outside, 20, { font: 'orb', literal: true }), x0 = Math.round(110 - (20 + 8 + tw) / 2);   // ice: blue, a flake before it
        flakeIcon(cv, x0 + 10, 31, 9.5, ICE);
        cv.text(v.outside, x0 + 28, 38, 20, ICE, { font: 'orb', literal: true });
    });
    p.cell('mode', { x: 220, y: 8, w: 360, h: 44 }, v.mode + '|' + v.theme, (cv) => {
        let size = 20;
        while (size > 12 && cv.textWidth(v.mode, size, { font: 'orb', literal: true, spacing: 3 }) > 340) size -= 2;
        cv.text(v.mode, 400, 38, size, (THEMES[v.theme] || THEMES.orange).text, { font: 'orb', align: 'center', literal: true, spacing: 3 });
    });
    p.cell('iat', { x: 580, y: 8, w: 220, h: 44 }, v.intake, (cv) => {
        cv.text('INTAKE', 676, 38, 13, DIM, { font: 'orbm', align: 'right', literal: true, spacing: 2 });
        cv.text(v.intake, 686, 38, 20, WHITE, { font: 'orb', literal: true });
    });
}

/** Gear and speed inside the tach. v: { gear, speed, unit } */
/* the centre (0.13.5): the speed large in the middle, its unit under it, the gear under that */
// the speed's box ends 8 px under its baseline and MPH's starts there (0.18.1: they overlapped by 14 px, and a
// change of the speed's figure count, 9 -> 10 mph, cleared the top of MPH where the speed is drawn on the panel)
const CENTRE_SPEED = { x: 0, y: 30, w: 300, h: 138 }, CENTRE_SPEED_BASE = 160;
const CENTRE_UNIT = { x: 60, y: 168, w: 180, h: 30 }, CENTRE_UNIT_BASE = 188;
const CENTRE_GEAR = { x: 30, y: 200, w: 240, h: 80 }, CENTRE_GEAR_BASE = 264, CENTRE_GEAR_SIZE = 64;
function drawCentre(p, v) {
    tabular(p, 'speed', CENTRE_SPEED, 150, CENTRE_SPEED_BASE, v.speed, 118, WHITE, '');
    p.cell('unit', CENTRE_UNIT, v.unit, (cv) => cv.text(v.unit, 150, CENTRE_UNIT_BASE, 18, ORANGE, { font: 'orbm', align: 'center', literal: true, spacing: 4 }));
    if (p.gpu && p.gpu.gear) { Object.assign(p.gpu.gear, { text: String(v.gear), col: WHITE, cx: 150 - CENTRE_GEAR.x, unitW: 0 }); }
    else p.cell('gear', CENTRE_GEAR, v.gear, (cv) => bigText(cv, v.gear, 150, CENTRE_GEAR_BASE, CENTRE_GEAR_SIZE, WHITE));
}

/**
 * Large Orbitron text centred on x, baseline y. The kit's largest Orbitron atlas (110 px) holds
 * only figures, so canvas.text() above 72 px draws no letters: here each letter comes from the
 * 72 px atlas scaled up, each figure from the 110 px one.
 */
function bigText(cv, str, x, y, size, col) {
    const c = rgba(col), parts = [];
    let w = 0;
    for (const ch of String(str)) {
        const fig = /[0-9.:-]/.test(ch);
        const f = fonts.get('orb', fig ? size : Math.min(size, 72), ch), g = f && f.glyphs[ch.codePointAt(0)];
        if (!g) continue;
        const k = size / f.size;
        parts.push({ f, g, k, x: w, ch });
        w += g[6] * k;
    }
    const x0 = x - w / 2;
    for (const p of parts) {
        const [gx, gy, gw, gh, ox, oy] = p.g;
        if (!gw || !gh) continue;
        if (p.ch === 'D') roundD(cv, p.f, p.g, x0 + p.x + ox * p.k, y + oy * p.k, p.k, col);
        else cv._blit(p.f, gx, gy, gw, gh, x0 + p.x + ox * p.k, y + oy * p.k, p.k, c);
    }
    return w;
}

/**
 * The gear's D (0.16.2): Orbitron's D is a rounded rectangle with small corners, read on the car as an O. This one
 * keeps its size, stroke and square left side, but its right side is a wide round bowl (corners of D_ROUND of its
 * height), so it reads as a D. The ink's box and stroke come from Orbitron's own glyph (its atlas).
 */
const D_ROUND = 0.45;
const INK = new Map();
function inkOf(f, g) {
    const key = f.family + f.size;
    if (INK.has(key)) return INK.get(key);
    const [gx, gy, gw, gh] = g, A = f.alpha, AW = f.atlasW, on = (x, y) => A[(gy + y) * AW + gx + x] >= 128;
    let x0 = gw, x1 = -1, y0 = gh, y1 = -1;
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (on(x, y)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const mid = Math.round((y0 + y1) / 2);
    let sw = 0;
    for (let x = x0; x <= x1 && on(x, mid); x++) sw++;
    const ink = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, sw };
    INK.set(key, ink);
    return ink;
}
function roundD(cv, f, g, dx, dy, k, col) {
    const ink = inkOf(f, g);
    const x = dx + ink.x * k, y = dy + ink.y * k, w = ink.w * k, h = ink.h * k, s = ink.sw * k, R = h * D_ROUND;
    const cx = x + w - R;
    cv.fillRect(x, y, s, h, col);                                   // the stem, square at both ends
    cv.fillRect(x, y, cx - x + 1, s, col);                          // top and bottom bars, a pixel into the bowl (no seam)
    cv.fillRect(x, y + h - s, cx - x + 1, s, col);
    cv.arc(cx, y + R, R - s, R, 0, 90, col);                        // the bowl: two round corners
    cv.arc(cx, y + h - R, R - s, R, 90, 180, col);
    cv.fillRect(x + w - s, y + R - 1, s, h - 2 * R + 2, col);       // and the straight between them, over the joins
}

module.exports = {
    flakeIcon, pumpIcon, bigText, needleSprite, gridBackground, duskBackground, duskTopBackground, streaksBackground, background, openBackground, BACKGROUNDS, BG_W, BG_H,
    THEMES, themeOf, tintBackground, AMBER, ICE, LOW_RANGE_KM, ICE_C, BOOST_DROP, boostRow, BOOST_BAR, boostBarU, drawBoostBar, TEMP_FIG, NOTCH_SCALE, STRIP_TOP, GEAR_WINDOW, OPEN_SCALE, LETTER_TOP, LETTER_WINDOW, stripOpen, stripShrinks, stripTop, stripCovers, DW, DH, DCX, DCY, R, NL, NUM_BOX, NEEDLE_IN, arcLayout, arcFace, numerals, numeralLevels, pasteNumeral, faceWith, arcFx,
    Panel, drawLeft, drawRight, drawStrip, drawCentre,
    CENTRE_GEAR, CENTRE_SPEED, CENTRE_SPEED_BASE, CENTRE_UNIT, CENTRE_GEAR_BASE, CENTRE_GEAR_SIZE, R_PROG, W_PROG, R_LIGHTS, W_LIGHTS, NUM_SIZE, NUM_GROW, NUM_REACH, ROW, figW, WHITE, ORANGE, DIM, NEEDLE_RED,
};
