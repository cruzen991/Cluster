'use strict';
/**
 * shot.js - a drawing of what a side camera sees, for the app's page: the real picture goes from the camera unit straight to
 * the cluster and never through the app. Node 8, no dependencies.
 *
 *   shot(cv, box, { side, mirror, cut })     the part `cut` ({ zoom, across, down }, view.js) of it in the box { x, y, w, h };
 *                                            without a cut the camera's whole picture
 *   frameOf(cut, aspect) -> { x, y, w, h }   the same part in the camera's picture, each 0..1 (as native/turncamera-video cuts it)
 *
 * The camera sits in the mirror and looks away from the car over half a circle, so the rear is at one end of its picture and
 * the front at the other. The road and the cars are placed in metres and projected on a cylinder: the cut moves over this
 * drawing as it does over the camera's picture. Everything is clipped here, the kit's software canvas cannot.
 */
const VW = 1280, VH = 480;                   // the camera's picture
const F = 386, SKY = 176, HC = 1.05;         // px in a radian, the horizon's row, the camera's height in m
const SKYLINE = [20, 34, 26, 44, 30, 18, 24, 38, 52, 34, 22, 30, 42, 28, 18, 26, 36, 48, 30, 22, 34, 40];

const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.substr(i, 2), 16));
const mix = (a, b, t) => { const p = rgb(a), q = rgb(b); return '#' + p.map((v, i) => ('0' + Math.round(v + (q[i] - v) * t).toString(16)).slice(-2)).join(''); };

/** A point d m out from the camera, z m ahead of it (behind: below 0) and up m over the road, in the left camera's picture. */
const at = (d, z, up) => [VW / 2 + F * Math.atan2(z, d), SKY + F * (HC - up) / Math.sqrt(d * d + z * z)];
/** A point of an endless line along the road, by the direction it is seen in. */
const seen = (d, up, a) => [VW / 2 + F * a, SKY + F * (HC - up) * Math.cos(a) / d];

function frameOf(cut, aspect) {
    const h = 100 / cut.zoom, w = Math.min(1, h * VH * aspect / VW);
    return { x: (1 - w) * cut.across / 100, y: (1 - h) * cut.down / 100, w, h };
}

/** What of a convex shape is in the box. */
function clip(pts, b) {
    let p = pts;
    [[0, b.x, 1], [0, b.x + b.w, -1], [1, b.y, 1], [1, b.y + b.h, -1]].forEach((e) => {
        const inside = (q) => (q[e[0]] - e[1]) * e[2] >= 0, out = [];
        p.forEach((q, i) => {
            const r = p[(i + 1) % p.length];
            if (inside(q)) out.push(q);
            if (inside(q) !== inside(r)) { const t = (e[1] - q[e[0]]) / (r[e[0]] - q[e[0]]); out.push([q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t]); }
        });
        p = out;
    });
    return p;
}
/** A convex shape in quads that lie over each other: side by side they would leave a fine line. */
function fill(cv, p, c) {
    if (p.length < 3) return;
    if (p.length === 3) { cv.quad([p[0], p[1], p[2], p[2]], c); return; }
    for (let i = 1; i + 2 < p.length; i++) cv.quad([p[0], p[i], p[i + 1], p[i + 2]], c);
}

function painter(cv, b, f, flip) {
    const X = (x) => { const u = (x / VW - f.x) / f.w; return b.x + (flip ? 1 - u : u) * b.w; };
    const Y = (y) => b.y + (y / VH - f.y) / f.h * b.h;
    const poly = (pts, c) => fill(cv, clip(pts.map((p) => [X(p[0]), Y(p[1])]), b), c);
    return {
        poly,
        /** Rows y0 to y1 over the whole width, from one colour to the other. */
        rows(y0, y1, c0, c1) {
            const a = Y(y0), z = Y(y1), top = Math.max(a, b.y), end = Math.min(z, b.y + b.h);
            if (end > top) cv.gradientRect(b.x, top, b.w, end - top, [[0, mix(c0, c1, (top - a) / (z - a))], [1, mix(c0, c1, (end - a) / (z - a))]]);
        },
        /** Between two endless lines along the road, [d, up] each. */
        endless(p, q, c) {
            const n = 20, dir = (i) => Math.PI * (Math.min(n, i) / n - 0.5);
            for (let i = 0; i < n; i++) poly([seen(p[0], p[1], dir(i)), seen(p[0], p[1], dir(i + 1.05)), seen(q[0], q[1], dir(i + 1.05)), seen(q[0], q[1], dir(i))], c);
        },
        /** The same from z0 to z1, in pieces: a straight line bends on the cylinder. */
        along(p, q, z0, z1, c) {
            const d = Math.min(p[0], q[0]), a0 = Math.atan2(z0, d), a1 = Math.atan2(z1, d), n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / 0.14));
            const z = (i) => d * Math.tan(a0 + (a1 - a0) * Math.min(n, i) / n);
            for (let i = 0; i < n; i++) poly([at(p[0], z(i), p[1]), at(p[0], z(i + 1.05), p[1]), at(q[0], z(i + 1.05), q[1]), at(q[0], z(i), q[1])], c);
        },
        /** A light's shine round a point; only well inside the box, as it is not clipped. */
        shine(p, r, c) {
            const x = X(p[0]), y = Y(p[1]), s = r / VH / f.h * b.h;
            if (x > b.x + s && x < b.x + b.w - s && y > b.y + s && y < b.y + b.h - s) for (let k = 8; k > 0; k--) cv.circle(x, y, s * k / 8, c);
        },
    };
}

/** A car whose near side is d m out; `end` is the z of the end that is seen, the rest lies behind it as seen from here. */
function car(p, o) {
    const w = 1.82, len = 4.5, dir = o.end < 0 ? -1 : 1, d = o.d, z = (k) => o.end + dir * k;
    const face = (d0, d1, u0, u1, c) => p.poly([at(d0, o.end, u0), at(d1, o.end, u0), at(d1, o.end, u1), at(d0, o.end, u1)], c);
    const wheel = (k, r, c) => p.poly([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => at(d - 0.01, z(k) + r * Math.cos(i * Math.PI / 6), 0.33 + r * Math.sin(i * Math.PI / 6))), c);
    p.along([d - 0.1, 0], [d + w + 0.1, 0], z(-0.2), z(len + 0.1), '#1b1f26');
    p.along([d, 0.24], [d, 0.96], z(0), z(len), o.side);
    p.along([d, 0.58], [d, 0.64], z(0), z(len), mix(o.side, '#ffffff', 0.18));
    [0.86, len - 0.86].forEach((k) => { wheel(k, 0.35, '#0c0f13'); wheel(k, 0.2, '#6b7684'); });
    face(d, d + w, 0.24, 0.96, o.face);
    p.poly([at(d, o.end, 0.96), at(d + w, o.end, 0.96), at(d + w, z(1.1), 0.99), at(d, z(1.1), 0.99)], mix(o.face, '#ffffff', 0.2));
    p.poly([at(d + 0.06, z(1), 0.96), at(d + 0.2, z(1.75), 1.43), at(d + 0.2, z(len - 1.05), 1.43), at(d + 0.06, z(len - 0.35), 0.96)], '#141c27');
    p.poly([at(d + 0.06, z(1), 0.96), at(d + w - 0.06, z(1), 0.96), at(d + w - 0.2, z(1.75), 1.43), at(d + 0.2, z(1.75), 1.43)], '#24344a');
    p.poly([at(d + 0.2, z(1.75), 1.42), at(d + w - 0.2, z(1.75), 1.42), at(d + w - 0.2, z(1.75), 1.48), at(d + 0.2, z(1.75), 1.48)], o.face);
    p.along([d + 0.2, 1.42], [d + 0.2, 1.48], z(1.75), z(len - 1.05), o.side);
    if (dir < 0) { face(d + 0.56, d + w - 0.56, 0.5, 0.74, '#11151b'); face(d + 0.62, d + w - 0.62, 0.32, 0.43, '#dfe5ec'); }
    [[d + 0.08, d + 0.46], [d + w - 0.46, d + w - 0.08]].forEach((l) => {
        face(l[0], l[1], 0.6, 0.76, dir < 0 ? '#fff6da' : '#ff4a44');
        p.shine(at((l[0] + l[1]) / 2, o.end, 0.68), dir < 0 ? 34 : 16, dir < 0 ? '#fff2c80e' : '#ff3b3018');
    });
}

function shot(cv, b, o) {
    const f = o.cut ? frameOf(o.cut, b.w / b.h) : { x: 0, y: 0, w: 1, h: 1 };
    const p = painter(cv, b, f, (o.side === 'right') !== !!o.mirror);
    p.rows(0, SKY, '#23375a', '#a9b4c6');
    const step = VW / SKYLINE.length;
    SKYLINE.forEach((h, i) => p.poly([[i * step, SKY - h], [(i + 1.04) * step, SKY - h], [(i + 1.04) * step, SKY + 3], [i * step, SKY + 3]], i % 3 ? '#42526b' : '#394861'));
    p.rows(SKY, VH, '#59626f', '#2b3038');
    p.endless([9.4, 0], [4000, 0], '#33443f');
    for (let z = -44; z <= 44; z += 4) p.along([9.4, 0], [9.4, 0.5], z, z + 0.16, '#6d7886');
    p.endless([9.4, 0.46], [9.4, 0.78], '#9aa5b3');
    p.endless([7.8, 0], [8.2, 0], '#d9dfe7');
    for (let z = -51; z <= 51; z += 8) p.along([4.3, 0], [4.62, 0], z, z + 3.4, '#e4e9ef');
    for (let z = -49; z <= 49; z += 8) p.along([0.72, 0], [0.9, 0], z, z + 3.4, '#e4e9ef');
    car(p, { d: 5.4, end: 6.5, side: '#49566a', face: '#66748a' });
    car(p, { d: 1.8, end: -2.3, side: '#8e1c26', face: '#cf303b' });
    // the own car's side, at the end toward its rear
    const edge = [[40, SKY - 128], [62, SKY - 24], [92, SKY + 92], [150, VH]];
    const part = (from, to, c) => {
        for (let i = 0; i + 1 < edge.length; i++) {
            const a = edge[i], b = edge[i + 1].map((v, k) => v + (v - a[k]) * 0.04);       // each a little into the next one
            p.poly([[a[0] * from, a[1]], [a[0] * to, a[1]], [b[0] * to, b[1]], [b[0] * from, b[1]]], c);
        }
    };
    p.poly([[0, SKY - 128], [edge[0][0], SKY - 128], [0, SKY - 150]], '#151b24');
    part(0, 1, '#151b24'); part(0.78, 1, '#222b38'); part(0.94, 1, '#4b5768');
}

module.exports = { shot, frameOf };
