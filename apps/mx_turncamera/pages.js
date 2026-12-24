'use strict';
/**
 * pages.js - the app's page on the centre screen (1600 x 520). Pure drawing: the model comes from main.js, the buttons
 * call m.act.*. Node 8.
 *
 *   left    the cluster as it is now: the two gauges and the map between them, or the picture in all of its place once it is
 *           really there; under it the two test buttons (standing still only, and with the video program there)
 *   right   the cut: the camera's whole picture (a drawing, shot.js) with a frame round the part that goes to the cluster,
 *           three steppers and back to the start; then what works: the turn signal, the camera, the video, the cluster - each
 *           with the reason when it does not
 *
 *   draw(cv, theme, m)     works(m)     BG     TEXTS (tests)
 *
 * Every button is a cv.target (a tap, or the iDrive controller turned onto it and pressed), in reading order.
 */
const G = require('./kit/gauges');
const S = require('./shot');
const { RANGE } = require('./view');

const W = 1600, TOP = 56, H = 448, M = 24, GAP = 16;
const C = { bg: '#05070a', card: '#10141b', raised: '#1d2430', line: '#262d39', text: '#eef2f7', sub: '#97a1b0', dim: '#566070',
    sel: '#4d9fff', ok: '#5fcf8a', warn: '#e0a14b', bad: '#e5585a', turn: '#3fd06c' };
const alpha = (hex, a) => hex + ('0' + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16)).slice(-2);
const text = (cv, s, x, y, size, c, align, font) => cv.text(String(s), x, y, size, c, { align: align || 'left', font: font || 'label' });
const card = (cv, x, y, w, h) => cv.roundRect(x, y, w, h, 26, C.card);
function fit(cv, s, w, size, font) {
    let t = String(s);
    if (cv.textWidth(t, size, { font: font || 'label' }) <= w) return t;
    while (t.length > 1 && cv.textWidth(t + '…', size, { font: font || 'label' }) > w) t = t.slice(0, -1);
    return t.replace(/\s+$/, '') + '…';
}
/** A triangle as a quad with its last corner twice: the GPU renderer has no triangles. */
const tri = (cv, p, c) => cv.quad([p[0], p[1], p[2], p[2]], c);
/** A turn arrow in a box of s: 'left' or 'right'. */
function arrow(cv, x, y, s, side, c) {
    const f = (k) => (side === 'left' ? x + s * k : x + s * (1 - k));
    tri(cv, [[f(0.06), y + s * 0.5], [f(0.52), y + s * 0.08], [f(0.52), y + s * 0.92]], c);
    cv.fillRect(Math.min(f(0.5), f(0.94)), y + s * 0.32, s * 0.44, s * 0.36, c);
}

/* ---------- the cluster, left ---------- */
/** A line with its corners cut off, a few times over. */
function smooth(p, times) {
    if (!times) return p;
    const out = [p[0]], mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (let i = 0; i + 1 < p.length; i++) out.push(mid(p[i], p[i + 1], 0.25), mid(p[i], p[i + 1], 0.75));
    return smooth(out.concat([p[p.length - 1]]), times - 1);
}
// Everything here is placed as on a photo of this cluster (px of it, 1920 wide; its middle is at 975, the right gauge is the
// left one turned over): the left gauge's line from its lower end round to the upper one, as the speed goes, the edge of its face,
// beside which the map shows, and cluster-render's map area (`k`: the size of its pixel)
const DIAL = smooth([[696, 570], [392, 566], [336, 532], [246, 424], [204, 320], [214, 250], [300, 160], [430, 74], [560, 44], [712, 26]], 3);
const FAR = DIAL.reduce((o, p, i) => o.concat(i ? o[i - 1] + Math.sqrt(Math.pow(p[0] - DIAL[i - 1][0], 2) + Math.pow(p[1] - DIAL[i - 1][1], 2)) : 0), []);
const FACE = [[560, 570], [502, 430], [486, 290], [600, 104], [640, 66]];
const MAP_AT = { x: 473, y: 104, k: 0.9325 };
const PANEL = { x: 167, y: 10, w: 1616 };     // the part of the photo drawn here
const MID = [470, 320], turned = (p) => [1950 - p[0], p[1]];
// where the speeds stand on the gauge's line (its scale is closer toward both ends)
const SPEEDS = [[0, [455, 568]], [20, [322, 520]], [40, [252, 430]], [60, [205, 310]], [100, [290, 168]], [140, [415, 82]], [200, [578, 42]], [260, [712, 26]]].map((m) => {
    const far = DIAL.map((p) => Math.pow(p[0] - m[1][0], 2) + Math.pow(p[1] - m[1][1], 2));
    return [m[0], FAR[far.indexOf(Math.min.apply(null, far))] / FAR[FAR.length - 1]];
});
/** A speed as a part of the line's length. */
function partOf(kmh) {
    const v = Math.max(0, Math.min(SPEEDS[SPEEDS.length - 1][0], kmh)), i = Math.max(1, SPEEDS.findIndex((m) => v <= m[0])), a = SPEEDS[i - 1], b = SPEEDS[i];
    return a[1] + (b[1] - a[1]) * (v - a[0]) / (b[0] - a[0]);
}
/** The gauge's line up to a part of its length. */
function upTo(part) {
    const end = FAR[FAR.length - 1] * Math.max(0, Math.min(1, part)), out = [];
    for (let i = 0; i < DIAL.length; i++) {
        if (FAR[i] <= end) { out.push(DIAL[i]); continue; }
        const t = (end - FAR[i - 1]) / (FAR[i] - FAR[i - 1]), a = DIAL[i - 1], b = DIAL[i];
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        break;
    }
    return out;
}
/** A line's point at a part of its length, by its corners only. */
const along = (p, t) => { const i = Math.min(p.length - 2, Math.floor(t * (p.length - 1))), f = t * (p.length - 1) - i; return [p[i][0] + (p[i + 1][0] - p[i][0]) * f, p[i][1] + (p[i + 1][1] - p[i][1]) * f]; };
/** The gauge's face, from its line inward: it lies over the map's corners. Each piece a little into the next one. */
function face(cv, at) {
    const n = 24, edge = smooth(FACE, 2), out = (i) => upTo(i / n).pop(), inn = (i) => along(edge, Math.min(1, i / n));
    const on = (p, q, t) => at([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    ['#0d1521', '#0a1019', '#080c13'].forEach((c, ring) => {
        for (let i = 0; i < n; i++) {
            const a = out(i), b = out(Math.min(n, i + 1.1)), d = inn(Math.min(n, i + 1.1)), e = inn(i);
            cv.quad([on(a, e, ring / 3), on(b, d, ring / 3), on(b, d, 1), on(a, e, 1)], c);
        }
    });
    cv.polyline(edge.map(at), 1.2, '#1c2531');
}
/** On black, and each line in one colour: a see-through one would be thicker at every joint. */
function gauge(cv, at, k, part) {
    const all = DIAL.map(at);
    cv.polyline(all, 12 * k, '#0b1018'); cv.polyline(all, 7 * k, '#18212e'); cv.polyline(all, 2.2 * k, '#7f8b9b');
    for (let v = 0; v <= 260; v += 20) {
        const p = upTo(partOf(v)).pop(), dx = MID[0] - p[0], dy = MID[1] - p[1], l = Math.sqrt(dx * dx + dy * dy), a = at(p), b = at([p[0] + dx / l * 20, p[1] + dy / l * 20]);
        cv.line(a[0], a[1], b[0], b[1], 1.6 * k, '#5d6877');
    }
    if (part > 0) { const on = upTo(part).map(at); cv.polyline(on, 9 * k, '#17375f'); cv.polyline(on, 3.4 * k, '#e8f1ff'); }
}
function map(cv, x, y, w, h) {
    const P = (u, v) => [x + u * w, y + v * h];
    const road = (pts, t, c) => cv.polyline(smooth(pts, 2).map((p) => P(p[0], p[1])), t, c);
    cv.gradientRect(x, y, w, h, [[0, '#101720'], [1, '#1a2533']]);
    cv.quad([P(0, 0.02), P(0.27, 0.02), P(0.2, 0.3), P(0, 0.4)], '#16291f');
    cv.quad([P(0.74, 0.7), P(1, 0.6), P(1, 1), P(0.68, 1)], '#132a40');
    [[[0.02, 0.56], [0.3, 0.5], [0.62, 0.62], [0.98, 0.5]], [[0.24, 0.02], [0.3, 0.4], [0.2, 0.98]], [[0.02, 0.84], [0.4, 0.78], [0.7, 0.9]], [[0.74, 0.02], [0.8, 0.3], [0.98, 0.36]]]
        .forEach((r) => road(r, 3, '#293a4e'));
    road([[0.02, 0.2], [0.4, 0.26], [0.98, 0.14]], 6, '#33475e');
    const way = [[0.5, 0.78], [0.5, 0.46], [0.56, 0.27], [0.8, 0.2], [0.98, 0.14]];
    road(way, 9, '#1d4f8f'); road(way, 5, '#5aa6ff');
    const c = P(0.5, 0.78), s = h * 0.085;
    cv.circle(c[0], c[1], s * 1.5, '#0d1a2b');
    tri(cv, [[c[0], c[1] - s], [c[0] - s * 0.8, c[1] + s * 0.8], [c[0], c[1] + s * 0.4]], '#ffffff');
    tri(cv, [[c[0], c[1] - s], [c[0] + s * 0.8, c[1] + s * 0.8], [c[0], c[1] + s * 0.4]], '#cfe0f7');
}
/**
 * Round corners, and a picture that fades into the black around it, as native/turncamera-video shows it on the cluster. Bands from
 * the edge inward, each one wider, lie over each other: side by side they would leave fine lines.
 */
function soften(cv, x, y, w, h) {
    const r = h / 5, n = 12, step = h / 16 / n, arc = 6;
    const clear = (i) => { const t = i / n; return t * t * (3 - 2 * t); };       // what of the picture is seen i steps from its edge
    for (let i = 0; i < n; i++) cv.strokeRoundRect(x - 1, y - 1, w + 2, h + 2, r + 1, 1 + (i + 1) * step, alpha('#000000', 1 - clear(i) / clear(i + 1)));
    // what is outside the round corners, and nothing beside the picture; its very edge last, where it ends between two pixels
    [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]].forEach((c) => {
        const at = (i) => { const q = Math.min(1, i / arc) * Math.PI / 2; return [c[0] + c[2] * (r - (r - 1) * Math.cos(q)), c[1] + c[3] * (r - (r - 1) * Math.sin(q))]; };
        for (let i = 0; i < arc; i++) tri(cv, [[c[0] - c[2], c[1] - c[3]], at(i), at(i + 1.4)], '#000000');
    });
    cv.strokeRoundRect(x - 1, y - 1, w + 2, h + 2, 0, 2.5, '#000000');
}
/**
 * The cluster's own fade of its map area toward both sides, where BMW's numbers stand: along an arc, widest a little below the
 * middle. Where half of the light is left, in the map's pixels, as measured on photos of a G05 with BMW's map on: `side` at the row
 * `mid`, `top` and `low` further in at the upper and the lower end. The same over a picture of ours.
 */
const ARC = { mid: 270, left: { side: 205, top: 95, low: 58 }, right: { side: 911, top: -74, low: -58 } }, OUT = 132, IN = 68;
function fadeSides(cv, x, y, w, h, area) {
    const k = w / area.w, n = 16, rows = 12, seen = (i) => { const t = (i + 0.5) / n; return i < n ? t * t * (3 - 2 * t) : 1; };
    const ys = []; for (let i = 0; i <= rows; i++) ys.push(Math.round(y - 1 + (h + 2) * i / rows));
    // each step lies over all that is further out: side by side they would leave fine lines
    [['left', 1, Math.floor(x) - 1], ['right', -1, Math.ceil(x + w) + 1]].forEach((q) => {
        const c = ARC[q[0]];
        const at = (yy, i) => { const r = (yy - y) / k - ARC.mid, f = r < 0 ? r / ARC.mid : r / (area.h - ARC.mid); return x + (c.side + (r < 0 ? c.top : c.low) * f * f + q[1] * ((i + 1) / n * (OUT + IN) - OUT)) * k; };
        for (let i = n - 1; i >= 0; i--) {
            const dark = alpha('#000000', 1 - seen(i) / seen(i + 1));
            for (let j = 0; j < rows; j++) cv.quad([[q[2], ys[j]], [at(ys[j], i), ys[j]], [at(ys[j + 1], i), ys[j + 1]], [q[2], ys[j + 1]]], dark);
        }
    });
}
/** The picture is on the cluster, not only asked for. */
const there = (m) => !!(m.now.side && m.program && m.state && m.state.shown && m.state.map === 'shown');
function cluster(cv, x, y, w, h, m) {
    const s = w / PANEL.w, X = (v) => x + (v - PANEL.x) * s, Y = (v) => y + (v - PANEL.y) * s;
    cv.roundRect(x, y, w, h, 18, '#000000');
    const area = m.cfg.map, k = MAP_AT.k * s, b = { x: X(MAP_AT.x), y: Y(MAP_AT.y), w: area.w * k, h: area.h * k }, now = there(m) ? m.now.side : null;
    if (now) { S.shot(cv, b, { side: now, mirror: m.mirror, cut: m.view }); } else map(cv, b.x, b.y, b.w, b.h);
    fadeSides(cv, b.x, b.y, b.w, b.h, area);
    soften(cv, b.x, b.y, b.w, b.h);
    const left = (p) => [X(p[0]), Y(p[1])], right = (p) => left(turned(p)), speed = typeof m.speed === 'number' ? m.speed : null;
    face(cv, left); face(cv, right);
    gauge(cv, left, s * 2, speed ? partOf(speed) : 0);
    gauge(cv, right, s * 2, 0);
    // BMW's numbers, over the map's two sides
    cv.line(X(448), Y(297), X(738), Y(299), 1.5, '#8d97a5'); cv.line(X(1212), Y(309), X(1493), Y(307), 1.5, '#8d97a5');
    text(cv, speed === null ? '-' : Math.round(speed / 1.609344), X(588), Y(382), 44, C.text, 'right', 'bold');
    text(cv, 'mph', X(602), Y(338), 16, C.sub);
    text(cv, m.stage || '-', X(1466), Y(392), 44, C.text, 'center', 'bold');
    text(cv, 'gear', X(1212), Y(348), 16, C.sub);
}
const SIDE = { left: 'Left', right: 'Right' };
function testButton(cv, x, y, w, h, side, m, can) {
    const on = m.now.test && m.now.side === side;
    cv.roundRect(x, y, w, h, 18, on ? alpha(C.turn, 0.2) : C.raised);
    if (on) cv.strokeRoundRect(x, y, w, h, 18, 2.5, C.turn);
    const s = 40, tx = side === 'left' ? x + 24 + s + 20 : x + w - 24 - s - 20, to = side;
    arrow(cv, side === 'left' ? x + 24 : x + w - 24 - s, y + (h - s) / 2, s, side, can ? (on ? C.turn : C.text) : C.dim);
    text(cv, SIDE[side] + ' camera', tx, y + h / 2 - 3, 22, can ? C.text : C.dim, to, 'bold');
    text(cv, on ? 'Tap to switch off' : can ? 'Show on the cluster' : m.program ? 'Standing still only' : 'No video program', tx, y + h / 2 + 23, 16, C.sub, to);
    if (can && cv.target) cv.target(x, y, w, h, () => m.act.test(side), 'test:' + side, 18);
}

/* ---------- the cut and what works, right ---------- */
// [the value (view.js), its name, what is on its two buttons]
const STEPS = [['zoom', 'Zoom', 'minus', 'plus'], ['across', 'Sideways', 'left', 'right'], ['down', 'Up and down', 'up', 'down']];
const SIGNS = ['minus', 'plus', 'left', 'right', 'up', 'down'];
/** Drawn: the kit's font has no minus of the plus's width, and no triangles. */
function sign(cv, what, x, y, c) {
    if (what === 'minus' || what === 'plus') {
        cv.fillRect(x - 10, y - 1.5, 20, 3, c);
        if (what === 'plus') cv.fillRect(x - 1.5, y - 10, 3, 20, c);
        return;
    }
    const d = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[what], s = 11;
    tri(cv, [[x + d[0] * s * 0.8, y + d[1] * s * 0.8], [x - d[0] * s * 0.6 + d[1] * s, y - d[1] * s * 0.6 + d[0] * s], [x - d[0] * s * 0.6 - d[1] * s, y - d[1] * s * 0.6 - d[0] * s]], c);
}
/** `end`: there is nothing further this way; still a button, or the controller would lose its place on it. */
function button(cv, x, y, w, h, what, key, run, off, end) {
    cv.roundRect(x, y, w, h, 14, C.raised);
    const c = off || end ? C.dim : C.text;
    if (SIGNS.indexOf(what) >= 0) sign(cv, what, x + w / 2, y + h / 2, c); else text(cv, what, x + w / 2, y + h / 2 + 7, 20, c, 'center', 'bold');
    if (!off && cv.target) cv.target(x, y, w, h, run, key, 14);
}
const TEXTS = {
    cam: { idle: ['waiting for D', 'dim'], ready: ['ready', 'ok'], kept: ['ready', 'ok'], starting: ['starting up', 'warn'], asking: ['switching on', 'warn'],
        on: ['on', 'ok'], parking: ['busy: BMW\'s parking view', 'warn'], crash: ['busy: a BMW recording', 'warn'], other: ['busy, perhaps Turn View', 'warn'],
        refused: ['the car gave no side picture', 'bad'], none: ['no camera service in the car', 'bad'] },
    // what the video program says is wrong (its state's `fault`): the line it belongs to, and the words
    fault: { stream: [2, 'no way to the cameras\' network'], decoder: [2, 'the video decoder does not work'],
        renderer: [3, 'the cluster service does not answer'], refused: [3, 'the cluster refused the picture'], held: [3, 'held until the next drive'] },
    // whose picture comes while another side is waited for
    seen: { front: 'the front camera', rear: 'the rear camera', left: 'the left camera', right: 'the right camera', two: 'two cameras at once', none: 'an unknown camera' },
};
/** The picture while a side is wanted: [text, colour]. */
function video(m, st) {
    if (st.shown) return [(st.size ? String(st.size).replace('x', ' × ') : 'jest') + (st.fps ? ', ' + Math.round(st.fps) + ' fps' : ''), 'ok'];
    if (st.packets === 0) return ['nothing from the cameras yet', 'warn'];
    if (st.camera && st.camera !== m.now.side && TEXTS.seen[st.camera]) return ['still the picture of ' + TEXTS.seen[st.camera], 'warn'];
    return ['waiting for a whole picture', 'warn'];
}
/** The four lines: [label, text, colour]. */
function works(m) {
    const out = [], cam = m.cam || {}, st = m.state || {};
    const turn = { left: 'left', right: 'right', both: 'hazard lights' }[m.turn];
    out.push(['Turn signal', turn || (m.turnSeen ? 'off' : 'nothing from the car yet'), turn ? 'ok' : m.turnSeen ? 'ok' : 'dim']);
    // without the video program the camera is not asked for (main.js)
    const c = !m.program && cam.phase === 'idle' ? ['waiting for the video program', 'dim'] : TEXTS.cam[cam.phase] || ['-', 'dim'];
    out.push(['Camera', c[0] + (cam.phase === 'on' && typeof cam.tookMs === 'number' ? ' (after ' + (cam.tookMs / 1000).toFixed(1) + ' s)' : ''), c[1]]);
    out.push(['Picture'].concat(!m.program ? ['no video program in the car', 'bad'] : m.now.side ? video(m, st) : ['ready', 'ok']));
    out.push(['Cluster'].concat(!m.program ? ['-', 'dim'] : st.map === 'shown' ? ['showing the picture', 'ok'] : st.map === 'blocked' ? ['set the middle of the cluster to the map', 'warn']
        : st.map === 'waiting' ? ['taking the picture', 'warn'] : m.now.side ? ['waiting for the picture', 'warn']
            : m.stage === 'D' ? ['waiting for the turn signal', 'dim'] : [m.stage ? 'shows only in D' : 'no gear from the car yet', 'dim']));
    const f = TEXTS.fault[st.fault];
    if (f && m.program) out[f[0]] = [out[f[0]][0], f[1], 'bad'];
    return out;
}
/** A word on the strip, at its lower corner. */
function end(cv, s, x, y, right) {
    const w = cv.textWidth(s, 14, { font: 'bold' }) + 16, l = right ? x - w : x;
    cv.roundRect(l, y - 21, w, 21, 8, '#05070ab8');
    text(cv, s, l + w / 2, y - 6, 14, C.text, 'center', 'bold');
}
function cut(cv, x, y, w, m) {
    // the left camera's picture as it is: the frame goes where the arrows say
    const s = { x: x + 28, y: y + 24, w: 336, h: 126 }, f = S.frameOf(m.view, m.cfg.map.w / m.cfg.map.h);
    const r = { x: s.x + f.x * s.w, y: s.y + f.y * s.h, w: f.w * s.w, h: f.h * s.h };
    S.shot(cv, s, { side: 'left', mirror: false });
    const shade = (l, t, e, b) => { if (e - l > 0.5 && b - t > 0.5) cv.fillRect(l, t, e - l, b - t, '#070a0fb0'); };
    shade(s.x, s.y, r.x, s.y + s.h); shade(r.x + r.w, s.y, s.x + s.w, s.y + s.h);
    shade(r.x, s.y, r.x + r.w, r.y); shade(r.x, r.y + r.h, r.x + r.w, s.y + s.h);
    cv.strokeRoundRect(s.x - 10, s.y - 10, s.w + 20, s.h + 20, 22, 10, C.card);
    cv.strokeRoundRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2, 12, 3, C.turn);
    end(cv, 'REAR', s.x + 10, s.y + s.h - 9, false); end(cv, 'FRONT', s.x + s.w - 10, s.y + s.h - 9, true);
    const tx = s.x + s.w + 22;
    text(cv, 'Frame', tx, y + 44, 24, C.text, 'left', 'bold');
    text(cv, 'What the cluster shows', tx, y + 72, 17, C.sub);
    button(cv, tx, y + 24 + 126 - 46, 140, 46, 'Reset', 'reset', m.act.reset, m.view.zoom === RANGE.zoom.def && m.view.across === RANGE.across.def && m.view.down === RANGE.down.def);
    const cw = (w - 56 - 2 * 22) / 3, bw = (cw - 10) / 2;
    STEPS.forEach((q, i) => {
        const cx = x + 28 + i * (cw + 22), v = m.view[q[0]], off = q[0] === 'down' && m.view.zoom === 100;
        text(cv, q[1], cx, y + 186, 18, off ? C.dim : C.sub);
        text(cv, v + ' %', cx + cw, y + 186, 19, off ? C.dim : C.text, 'right', 'bold');
        button(cv, cx, y + 198, bw, 50, q[2], q[0] + '-', () => m.act.step(q[0], -1), off, v <= RANGE[q[0]].min);
        button(cv, cx + bw + 10, y + 198, bw, 50, q[3], q[0] + '+', () => m.act.step(q[0], 1), off, v >= RANGE[q[0]].max);
    });
}
function status(cv, x, y, w, m) {
    cv.fillRect(x + 28, y, w - 56, 1, C.line);
    works(m).forEach((r, i) => {
        const yy = y + 40 + i * 38;
        cv.circle(x + 36, yy - 7, 6, C[r[2]]);
        text(cv, r[0], x + 56, yy, 20, C.sub);
        text(cv, fit(cv, r[1], w - 28 - 220, 20, 'bold'), x + 220, yy, 20, r[2] === 'bad' ? C.bad : C.text, 'left', 'bold');
    });
}

const BADGE = { left: 'LEFT', right: 'RIGHT' };
function draw(cv, theme, m) {
    cv.fillRect(0, 0, W, 520, C.bg);
    const lw = 872, rx = M + lw + GAP, rw = W - M - rx, y0 = TOP, th = 88, ch = H - 48 - 16 - th, ty = y0 + 24 + ch + 16, tw = (lw - 48 - GAP) / 2;
    card(cv, M, y0, lw, H);
    cluster(cv, M + 24, y0 + 24, lw - 48, ch, m);
    const can = m.program && m.stage !== 'R' && !(typeof m.speed === 'number' && m.speed >= m.cfg.testMaxKmh);
    testButton(cv, M + 24, ty, tw, th, 'left', m, can);
    testButton(cv, M + 24 + tw + GAP, ty, tw, th, 'right', m, can);
    card(cv, rx, y0, rw, H);
    cut(cv, rx, y0, rw, m);
    status(cv, rx, y0 + 270, rw, m);
    const b = !m.active ? { text: m.own ? 'OFF FOR THIS PROFILE' : 'OFF', color: C.warn } : m.now.side ? { text: BADGE[m.now.side], color: C.turn } : null;
    G.frame(cv, Object.assign({}, theme, { bg: C.bg, sel: C.sel, selText: C.text, dim: C.sub }), ['TURNCAMERA'], 0, [b]);
}

module.exports = { draw, works, BG: C.bg, TEXTS, COLORS: C };
