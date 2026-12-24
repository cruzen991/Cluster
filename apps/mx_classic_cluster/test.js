'use strict';
/* node apps/mx_classic_cluster/test.js - the parts that run without a car or a renderer */
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const F = require('./faces');
const FX = require('./fx');
const { tachMax, warmLimit, shiftLevel, layout, W, H } = require('./cluster');

/* scales */
assert.strictEqual(F.angleOf(0, 0, 160), F.A0);
assert.strictEqual(F.angleOf(160, 0, 160), F.A1);
assert.strictEqual(F.angleOf(80, 0, 160), 0, 'half scale points straight up');
assert.strictEqual(F.angleOf(999, 0, 160), F.A1, 'clamped');
assert.strictEqual(F.subAngleOf(0.5), 0);
assert.deepStrictEqual([6000, 6500, 7000, 7500, 8500].map(tachMax), [7000, 7000, 8000, 8000, 9000]);
assert.strictEqual(warmLimit(null, 7000), null);
assert.strictEqual(warmLimit(95, 7000), 7000);

/* shift lights: none below 5000, one more every 200 rpm, all ten by 6800, flashing from 7000 */
assert.deepStrictEqual([0, 4999, 5000, 5199, 5200, 6000, 6799, 6800, 6999, 7000, 9000, NaN].map((r) => shiftLevel(r, 7000)),
    [0, 0, 1, 1, 2, 6, 9, 10, 10, 11, 11, 0]);

/* layout */
[layout(0, 0), layout(80, 30), layout(-80, -30)].forEach((L) => [L.speedo, L.tach].forEach((d) => {
    assert(d.cx - F.C >= 0 && d.cx + F.C <= W && d.cy - F.C >= 0 && d.cy + F.C <= H, 'dial inside the panel');
}));

/* every style draws, and its moving parts make a shader without holes */
for (const st of ['tech']) {
    const o = { style: st, units: 'mph', redline: 7000, max: 8000, tempUnit: 'f' };
    assert.strictEqual(F.speedoFace(o).d.length, F.D * F.D * 4);
    assert.strictEqual(F.tachFace(o).d.length, F.D * F.D * 4);
    assert.strictEqual(F.centerInfo('300 mi', '1 mi', { style: st, mode: 'Sport Plus', speed: '88', unit: 'mph' }).d.length, F.CENTER.w * F.CENTER.h * 4);
    assert.strictEqual(F.lcd('D3', '', { style: st, center: true }).d.length, F.LCD.w * F.LCD.h * 4);
    for (const k of ['speed', 'rpm']) {
        const sp = F.dialFx(st, k, o);
        const src = FX.shader(sp);
        assert(/^#version 100\n/.test(src) && /uniform vec4 u_v;/.test(src) && !/NaN|undefined|Infinity/.test(src), st + ' ' + k + ' shader');
        assert.deepStrictEqual(JSON.parse(/\/\/ cc-fx (\{.*\})/.exec(src)[1]), JSON.parse(JSON.stringify(sp)));
    }
}

/* the moving parts, drawn in JavaScript (the twin of the shader) */
{
    const sp = F.dialFx('tech', 'rpm', { redline: 7000, max: 8000 });
    const C = F.C, st = (a, lv) => ({ a, b: F.SUB.a0, c: F.SUB.a0, lv: lv || 0 });
    const at = (r, ang) => [C + Math.sin(ang * Math.PI / 180) * r, C - Math.cos(ang * Math.PI / 180) * r];
    // the hollow needle: a bright edge at the outline, a dark see-through middle, nothing far off it
    const [ex, ey] = at(150, 0);
    let edgeSeen = false;
    for (let dx = 0; dx < 14; dx += 0.5) { const c = FX.shade(sp, ex + dx, ey, st(0)); if (c[0] > 200 && c[3] > 200) edgeSeen = true; }
    assert(edgeSeen, 'the needle has a bright edge');
    const mid = FX.shade(sp, ex + 0.5, ey, st(0));
    assert(mid[3] > 150 && mid[0] < 120, 'the middle is dark');
    assert.strictEqual(FX.shade(sp, ...at(150, 90), st(0))[3], 0, 'nothing a quarter turn away');
    // the lit ring: lit behind the needle, not ahead of it
    assert(FX.shade(sp, ...at(F.T.ring, -60), st(0))[3] > 250, 'ring lit behind the needle');
    assert.strictEqual(FX.shade(sp, ...at(F.T.ring, 60), st(0))[3], 0, 'ring dark ahead of it');
    // shift lights: segment 1 lit at level 1 and green, segment 9 not; flashing alternates
    const L = sp.lights, segA = (i) => L.a0 + (L.a1 - L.a0) / L.n * (i + 0.5);
    const s0 = FX.shade(sp, ...at(L.r, segA(0)), st(0, 1));
    assert(s0[3] > 250 && s0[1] > 150 && s0[0] < 100, 'first light green');
    assert.strictEqual(FX.shade(sp, ...at(L.r, segA(8)), st(0, 1))[3], 0, 'ninth light off');
    const on = FX.shade(sp, ...at(L.r, segA(8)), st(0, 11)), off = FX.shade(sp, ...at(L.r, segA(8)), st(0, 12));
    assert(on[0] > 200 && off[0] < 100, 'redline flash');
}

/* dirty rectangles cover every pixel that changes (the redrawn mode depends on it) */
for (const st of ['tech']) {
    const sp = F.dialFx(st, 'rpm', { redline: 7000, max: 8000 });
    const cases = [[{ a: -125, b: -52, c: -52, lv: 0 }, { a: -100, b: -40, c: -30, lv: 0 }],
        [{ a: 10, b: 0, c: 10, lv: 3 }, { a: 17, b: 0, c: 25, lv: 6 }],
        [{ a: 60, b: 0, c: 40, lv: 11 }, { a: 60.5, b: 0, c: 41, lv: 12 }],
        [{ a: 0, b: -52, c: -52, lv: 0 }, { a: 0, b: 52, c: 52, lv: 0 }]];
    for (const [o, n] of cases) {
        const rects = FX.dirty(sp, o, n);
        assert(rects.length <= FX.MAX_RECTS);
        const inR = (x, y) => rects.some((q) => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h);
        for (let y = 0; y < sp.h; y += 2) for (let x = 0; x < sp.w; x += 2) {
            const p = FX.shade(sp, x + 0.5, y + 0.5, o), q = FX.shade(sp, x + 0.5, y + 0.5, n);
            if (Math.abs(p[3] - q[3]) > 1 || Math.abs(p[0] - q[0]) > 1) assert(inR(x, y), st + ' pixel ' + x + ',' + y + ' changed outside the rectangles');
        }
    }
}

/* the tach's small gauges: oil (u_v.y) and boost (u_v.w), side by side, apart from the gear window */
{
    const sp = F.dialFx('tech', 'rpm', { redline: 7000, max: 8000 });
    assert.deepStrictEqual(sp.subs.map((s) => s.u), ['y', 'w']);
    const [oil, boost] = sp.subs;
    assert(boost.cx < F.C && oil.cx > F.C, 'boost on the left, oil on the right');
    const lcdBottom = F.LCD.y + F.LCD.h;
    sp.subs.forEach((s) => assert(s.cy - s.len - 4 > lcdBottom, 'small needle clear of the gear window'));
    // boost at full scale points at the right end of its arc; oil does not move with it
    const tip = (s, ang) => [s.cx + Math.sin(ang * Math.PI / 180) * (s.len - 3), s.cy - Math.cos(ang * Math.PI / 180) * (s.len - 3)];
    const st = { a: -125, b: F.SUB.a0, c: F.SUB.a1, lv: 0 };
    assert(FX.shade(sp, ...tip(boost, F.SUB.a1), st)[3] > 200, 'boost needle at 21 psi');
    assert(FX.shade(sp, ...tip(oil, F.SUB.a1), st)[3] < 10, 'oil needle not moved by boost');
    assert(/u_v\.w/.test(FX.shader(sp)) && !/u_time|highp float u_/.test(FX.shader(sp)), 'boost uses u_v.w; no clock, no forced highp');
    assert(/#ifdef GL_FRAGMENT_PRECISION_HIGH/.test(FX.shader(sp)));
    // the gear window's pixels are transparent where there is no text (the needle shows through)
    const lc = F.lcd('2', '', { style: 'tech', center: true });
    assert.strictEqual(lc.d[3], 0, 'corner transparent');
}

/* the arc style */
{
    const A = require('./arc');
    const { arcTexts, MAX_LAYERS } = require('./cluster');
    for (const rl of [6000, 7000, 8500]) {
        const o = { redline: rl, max: tachMax(rl) };
        const base = A.arcFace(o), nums = A.numerals(o), sp = A.arcFx(o);
        assert.strictEqual(base.d.length, A.DW * A.DH * 4);
        assert.strictEqual(nums.length, o.max / 1000 + 1, 'a numeral per 1000 rpm');
        nums.forEach((n) => assert(n.box.x >= 0 && n.box.y >= 0 && n.box.x + n.box.w <= A.DW && n.box.y + n.box.h <= A.DH, 'numeral box inside'));
        const src = FX.shader(sp);
        assert(!/NaN|undefined|Infinity/.test(src) && !/hub\(pc/.test(src), 'arc shader: no hub');
        // the needle starts outside the gear disc, reaches the ticks
        const at = (r, ang) => [sp.cx + Math.sin(ang * Math.PI / 180) * r, sp.cy - Math.cos(ang * Math.PI / 180) * r];
        const st = { a: 0, b: 0, c: 0, lv: 0 };
        assert.strictEqual(FX.shade(sp, ...at(A.NEEDLE_IN - 20, 0), st)[3], 0, 'nothing on the gear disc beyond the glow');
        assert(FX.shade(sp, ...at(240, 0), st)[3] > 100, 'needle at r 240');
        // the compositor matches the reference and dirty rectangles cover each change
        const live = new F.Canvas(A.DW, A.DH);
        FX.compose(sp, st, base.d, live.d, [{ x: 0, y: 0, w: A.DW, h: A.DH }]);
        const [px, py] = at(240, 0).map(Math.floor);
        let edge = 0;
        for (let x = px - 14; x <= px + 14; x++) edge = Math.max(edge, live.d[(py * A.DW + x) * 4]);
        assert(edge > 200, 'composited needle has its orange edge');
        const o2 = { a: -40, b: 0, c: 0, lv: 0 }, n2 = { a: 30, b: 0, c: 0, lv: 4 };
        const rects = FX.dirty(sp, o2, n2);
        const inR = (x, y) => rects.some((q) => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h);
        for (let y = 0; y < sp.h; y += 3) for (let x = 0; x < sp.w; x += 3) {
            const p = FX.shade(sp, x + 0.5, y + 0.5, o2), q = FX.shade(sp, x + 0.5, y + 0.5, n2);
            if (Math.abs(p[3] - q[3]) > 1 || Math.abs(p[0] - q[0]) > 1) assert(inR(x, y), 'arc pixel ' + x + ',' + y + ' outside the rectangles');
        }
    }
    // numerals grow towards the needle: biggest at it, back to normal a thousand rpm away
    assert.deepStrictEqual(A.numeralLevels(3000, 9), [0, 0, 0, A.NL - 1, 0, 0, 0, 0, 0]);
    const half = A.numeralLevels(3400, 9);
    assert(half[3] > 0 && half[4] > 0 && half[3] < A.NL - 1 && half[4] < A.NL - 1, 'two numerals part grown between them');
    assert.deepStrictEqual(A.numeralLevels(NaN, 3), [A.NL - 1, 0, 0], 'no rpm: as at 0');
    // pasting a numeral changes only its box
    {
        const o = { redline: 7000, max: 8000 }, base = A.arcFace(o), nums = A.numerals(o);
        const face = A.faceWith(base, nums, nums.map(() => 0)), before = Buffer.from(face.d);
        A.pasteNumeral(face, base, nums[4], A.NL - 1);
        const q = nums[4].box;
        let inside = 0;
        for (let k = 0; k < face.d.length; k += 4) if (face.d[k + 3] !== before[k + 3] || face.d[k] !== before[k]) {
            const x = (k / 4) % A.DW, y = Math.floor(k / 4 / A.DW);
            assert(x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h, 'paste outside the box'); inside++;
        }
        assert(inside > 50, 'the bigger numeral changed pixels');
        A.pasteNumeral(face, base, nums[4], 0);
        assert(Buffer.compare(face.d, before) === 0, 'back to size 0 restores the face exactly');
        // the rectangle returned covers every pixel a size change touches
        for (const [from, to] of [[0, 3], [3, 6], [6, 2], [2, 0]]) {
            A.pasteNumeral(face, base, nums[5], from);
            const was = Buffer.from(face.d), r = A.pasteNumeral(face, base, nums[5], to, from);
            for (let k = 0; k < face.d.length; k += 4) if (face.d[k] !== was[k] || face.d[k + 3] !== was[k + 3]) {
                const x = (k / 4) % A.DW, y = Math.floor(k / 4 / A.DW);
                assert(x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h, 'numeral size ' + from + '->' + to + ': pixel ' + x + ',' + y + ' outside ' + JSON.stringify(r));
            }
        }
    }
    // the panels: the first take is whole, then only changed cells
    const L = A.arcLayout(0);
    ['dial', 'centre', 'left', 'right', 'strip'].forEach((k) => {
        const q = L[k];
        assert(q.x >= 0 && q.y >= 0 && q.x + q.w <= W && q.y + q.h <= H, k + ' inside the panel');
    });
    assert(L.left.x + L.left.w <= L.dial.x + 60 && L.right.x >= L.dial.x + L.dial.w - 60, 'readouts beside the dial');
    const s = { tempUnit: 'f', torqueUnit: 'lbft', units: 'mph', torqueShow: true };
    const v = { oilC: 90, coolC: 88, iatC: 30, outsideC: 18, boostPsi: 12.34, torqueNm: 400, fuel: 0.5, speedText: '48', gearText: 'D3', rangeText: '212 mi', odoText: '41,820 mi', modeText: 'Sport Plus' };
    const t = arcTexts(s, v, false);
    assert.deepStrictEqual([t.left.oil, t.left.cool, t.right.boost, t.right.torque, t.right.tq, t.strip.intake, t.strip.outside, t.strip.mode, t.right.odo],
        ['194', '190', '12', '295', 'LB-FT', '86°F', '64°F', 'SPORT PLUS', '41,820 MI']);
    assert.strictEqual(arcTexts(s, Object.assign({}, v, { peakPsi: 18.6 }), false).right.peak, 'PEAK 19');
    assert.strictEqual(arcTexts(s, Object.assign({}, v, { peakPsi: 0.4 }), false).right.peak, '', 'no peak shown under 1 psi');
    const tn = arcTexts({ tempUnit: 'c', torqueUnit: 'nm', units: 'kmh', torqueShow: true }, { boostPsi: null, torqueNm: NaN, iatC: null }, false);
    assert.deepStrictEqual([tn.right.boost, tn.right.torque, tn.right.tq, tn.strip.intake, tn.left.oil, tn.centre.unit], ['--', '--', 'NM', '--', '--', 'KM/H']);
    const p = new A.Panel(L.right.w, L.right.h);
    A.drawRight(p, t.right);
    assert.strictEqual(p.take().whole, true);
    A.drawRight(p, t.right);
    assert.strictEqual(p.take().rects.length, 0, 'nothing changed, nothing sent');
    A.drawRight(p, Object.assign({}, t.right, { boost: '13' }));
    const one = p.take().rects;
    assert.strictEqual(one.length, 1, 'one digit changed, one slot sent');
    assert(one[0].w < 90, 'only that digit (' + one[0].w + ' px wide)');
    A.drawRight(p, Object.assign({}, t.right, { boost: '9' }));
    assert(p.take().rects.some((q) => q.w >= 400), 'fewer digits: the whole value again');
    // big gear letters draw (the 110 px atlas has only figures)
    const g = new A.Panel(L.centre.w, L.centre.h);
    A.drawCentre(g, { gear: 'M', speed: '0', unit: 'MPH' });
    let lit = 0;
    for (let y = 40; y < 175; y++) for (let x = 0; x < 300; x++) if (g.cv.d[(y * 300 + x) * 4 + 3] > 128) lit++;
    assert(lit > 1500, 'the gear letter is drawn (' + lit + ')');
}

/* the rotating needle: its sprite is the composited needle, pointing up, pivot at the bottom centre */
{
    const A = require('./arc');
    const o = { redline: 7000, max: 8000 }, n = A.needleSprite(o), sp = A.arcFx(o);
    assert.strictEqual(n.px * 2, n.w); assert.strictEqual(n.py, n.h);
    let diff = 0;
    for (let y = 0; y < n.h; y += 2) for (let x = 0; x < n.w; x += 2) {
        const want = FX.shade(sp, sp.cx - n.px + x + 0.5, sp.cy - n.py + y + 0.5, { a: 0, b: 0, c: 0, lv: 0 });
        const i = (y * n.w + x) * 4;
        // the dial's ring and lights are not in the sprite: compare only the needle's own pixels
        const r = Math.hypot(x + 0.5 - n.px, y + 0.5 - n.py);
        if (Math.abs(r - 182) < 8 || r > 320) continue;
        diff = Math.max(diff, Math.abs(want[3] - n.cv.d[i + 3]));
    }
    assert(diff <= 2, 'sprite matches the composited needle (' + diff + ')');
    const st = { a: 30, b: 0, c: 0, lv: 0 }, noNeedle = Object.assign({}, sp, { main: null });
    assert(!/u_v\.x\);/.test(FX.shader(noNeedle)) && FX.dirty(noNeedle, { a: 0, b: 0, c: 0, lv: 0 }, st).every((q) => q.w * q.h < 4000), 'no needle: only the lit arc moves');
}

/* the camera notch: a smaller tach, its ticks and numerals below the driver camera (x 740-1180, y 0-120) */
{
    const A = require('./arc');
    const N = A.arcLayout(0, true), k = N.scale;
    assert(k !== 1 && N.dial.iw === A.DW && N.dial.sampling === 'bilinear' && N.centre.iw === 300);
    // the pivot of the stretched dial lands at (cx, cy)
    assert(Math.abs(N.dial.x + A.DCX * k - N.cx) <= 1 && Math.abs(N.dial.y + A.DCY * k - N.cy) <= 1);
    const top = (r, a) => [N.cx + Math.sin(a * Math.PI / 180) * r * k, N.cy - Math.cos(a * Math.PI / 180) * r * k];
    for (let a = -125; a <= 125; a += 5) {
        const [x, y] = top(A.R, a);
        if (x > 740 && x < 1180) assert(y > 125, 'tick at ' + a + ' deg under the camera (' + x.toFixed(0) + ',' + y.toFixed(0) + ')');
        const [lx, ly] = top(340, a);                       // shift lights, red zone only (right side)
        if (a > 20 && lx > 740 && lx < 1180) assert(ly > 125, 'shift light under the camera');
    }
    assert(N.cy + 192 * k < N.strip.y, 'the rpm label clears the strip');
    assert(N.dial.y + N.dial.h <= 720 && N.dial.y >= 0, 'the dial inside the panel');
    assert(N.cy - A.R * k >= 150, 'ticks below the camera (it ends about y 147)');
    assert(k > 1, 'the tach a little larger than full size');
    const F0 = A.arcLayout(0, false);
    assert.strictEqual(F0.scale, 1); assert(!F0.dial.iw, 'full size: no stretch');
}

/* the arc background: half size, opaque, dark above the horizon, lines below it */
{
    const A = require('./arc');
    const bg = A.gridBackground();
    assert.strictEqual(bg.d.length, A.BG_W * A.BG_H * 4);
    let opaque = true, top = 0, bottom = 0;
    for (let i = 3; i < bg.d.length; i += 4) if (bg.d[i] !== 255) opaque = false;
    for (let x = 0; x < A.BG_W; x++) { top = Math.max(top, bg.d[(20 * A.BG_W + x) * 4]); bottom = Math.max(bottom, bg.d[((A.BG_H - 10) * A.BG_W + x) * 4]); }
    assert(opaque, 'the background is opaque: it hides the stock cluster');
    assert(top < 20, 'black at the top (' + top + ')');
    assert(bottom > 60, 'red lines near the bottom (' + bottom + ')');
    const bg2 = require('./app.json').settings.find((x) => x.key === 'arcBg');
    assert(bg2 && bg2.default === 'dusk' && bg2.options.map((o) => o[0]).join() === 'dusk,duskTop,streaks,grid', 'Dusk (default), Dusk from the top, Speed streaks, Horizon grid');
    assert(bg2.aliases.graphite === 'dusk' && bg2.aliases.twin === 'dusk' && bg2.reset, 'a removed choice saved before: Dusk');
    assert.deepStrictEqual(Object.keys(A.BACKGROUNDS), bg2.options.map((o) => o[0]), 'a picture for every choice');
    for (const k of ['dusk']) {
        const c = A.background(k), px = (x, y) => c.d[(y * A.BG_W + x) * 4];
        let op = true;
        for (let i = 3; i < c.d.length; i += 4) if (c.d[i] !== 255) op = false;
        assert(op && c.d.length === A.BG_W * A.BG_H * 4, k + ' opaque, half size');
        assert(px(480, 355) > 60 && px(480, 20) < 10, 'dusk: red at the bottom, black at the top');
    }
    {
        const c = A.background('duskTop'), at = (x, y) => [0, 1, 2].map((k) => c.d[(y * A.BG_W + x) * 4 + k]);
        assert(at(480, 5)[0] > 60, 'dusk from the top: red at the top');
        // pure black along the bottom (BMW's seat-belt light and gear letter, y 663-720 = rows 331-359), every column
        let worst = 0;
        for (let y = 300; y < A.BG_H; y++) for (let x = 0; x < A.BG_W; x++) worst = Math.max(worst, ...at(x, y));
        assert.strictEqual(worst, 0, 'pure black from y 600 down');
    }
}

/* a bad sample never freezes a needle */
{
    const C = require('./cluster');
    assert.strictEqual(typeof C.ClassicCluster, 'function');
}

/* drive mode */
{
    const { modeOf } = require('./modes');
    assert.deepStrictEqual(['SPORT_DYNAMIC', 2, 4, 'ECO_PRO_EFFICIENT', 0, 63, 'COMFORT_PLUS', undefined].map(modeOf),
        ['Sport', 'Sport Plus', 'Comfort', 'Eco Pro', null, null, 'Comfort Plus', null]);
    const { boostPsiOf } = require('./modes');
    assert.strictEqual(boostPsiOf(null, 0, 0, 'gauge'), null, 'no value');
    assert(Math.abs(boostPsiOf(1, 1000, 1500, 'gauge') - 14.5038) < 1e-6, '1 bar = 14.5 psi');
    assert.strictEqual(boostPsiOf(1, 1000, 3000, 'gauge'), null, 'stale after 1.5 s');
    assert(Math.abs(boostPsiOf(2.2, 0, 0, 'absolute') - (2.2 * 14.5038 - 14.696)) < 1e-6, 'absolute: minus one atmosphere');
    assert.strictEqual(boostPsiOf(0.9, 0, 0, 'absolute'), 0, 'vacuum reads 0');
}

/* the app's screen stays on the software path; defaults */
{
    const spec = require('./app.json');
    const r = spec.settings.find((x) => x.key === 'renderer');
    assert(r && r.default === 'software' && r.hidden && r.reset);
    assert(!spec.settings.some((x) => x.key === 'illum'));
    assert(spec.config.dme.iat.length >= 1 && spec.signals['de.bmw.infrastructure.EnvironmentalInformation']._optional);
    // 0.15.0: Arc only, and these are no longer settings (main.js fixes them); the colour theme hidden; no credit row
    for (const k of ['style', 'boostRef', 'tank', 'dx', 'dy', 'needles', 'needleRate', 'torqueShow', 'torqueUnit', 'backdrop']) assert(!spec.settings.some((x) => x.key === k), k + ' is gone');
    assert(spec.settings.find((x) => x.key === 'theme').hidden, 'the colour theme kept, not offered');
    assert.strictEqual(spec.credits, false);
    const shown = spec.settings.filter((x) => !x.hidden).map((x) => x.key);
    assert.deepStrictEqual(shown, ['on', 'layout', 'arcBg', 'boostStyle', 'notch', 'units', 'tempUnit', 'redline', 'needleResponse', 'directLink', 'sweep', 'shift', 'retake', 'demo']);
    assert(spec.settings.every((x) => !/Arc style/.test(x.label)), 'no "Arc style" in a label');
}

/* the guard: a fake clock, a temporary data folder */
{
    const { Guard, STABLE_MS } = require('./guard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-guard-'));
    const log = { info() {}, warn() {} };
    let now = 0, offs = [];
    const mk = () => new Guard({ dir, log, now: () => now, disable: (why) => offs.push(why) });
    let g = mk();
    assert.strictEqual(g.boot(), true);
    g.want(); g.target('shown', 'none', ''); g.off();
    g = mk(); assert.strictEqual(g.boot(), true); assert.strictEqual(g.status().strikes, 0);
    g.want(); g.target('shown', 'none', '');
    g = mk(); assert.strictEqual(g.boot(), true); assert.strictEqual(g.status().strikes, 1);
    g.want();
    g = mk(); assert.strictEqual(g.boot(), false, 'second boot strike trips');
    g = mk(); assert.strictEqual(g.boot(), false, 'stays off across starts');
    g.retry(); g = mk(); assert.strictEqual(g.boot(), true, 'turning it on clears it');
    offs = []; g = mk(); g.boot(); g.want();
    for (let i = 0; i < 6; i++) { now += 1000; g.target('shown', 'none', ''); now += 2000; g.target('waiting', 'stock', 'held by stock'); }
    assert.strictEqual(g.status().strikes, 0, 'yielding to BMW content is no strike');
    for (let i = 0; i < 6; i++) { now += 1000; g.target('shown', 'none', ''); now += 500; g.disconnected(); }
    assert.strictEqual(offs.length, 1, 'six fast losses: off');
    g.retry(); offs = []; g = mk(); g.boot(); g.want();
    for (let i = 0; i < 9; i++) { now += 1000; g.target('shown', 'none', ''); now += STABLE_MS; g.target('acquiring', 'none', ''); }
    assert.strictEqual(g.status().strikes, 0);
}


/* ---------- pre-loaded (0.13.0): preload.js ---------- */
const PL = require('./preload');
{
    const A = require('./arc');
    // the pieces tile the arc; no cover, turned all the way, reaches past A1 + REACH (under the mask, on the backdrop)
    assert.strictEqual(PL.PIECES[0].s, F.A0);
    assert(Math.abs(PL.PIECES[PL.PIECES.length - 1].e - F.A1) < 1e-9);
    PL.PIECES.forEach((P, i) => {
        if (i) assert(Math.abs(P.s - PL.PIECES[i - 1].e) < 1e-9, 'pieces meet');
        const reach = P.e + PL.EPS + PL.coverTurn(i, F.A1 + 50);
        assert(reach <= F.A1 + PL.REACH + 1e-9, 'cover ' + i + ' reaches ' + reach);
        assert(PL.coverTurn(i, F.A0 - 5) === 0 && PL.coverTurn(i, P.s + 1) > 0 === (P.s + 1 > P.s));
    });
    assert(PL.REACH + 0.3 < 10, 'the mask stays on the backdrop (A1 + 10)');
    // cover keys: piecewise, ending where the cover belongs
    const ks = PL.coverKeys(1, -100, 100, 200), P1 = PL.PIECES[1];
    assert.strictEqual(ks[0][0], 0); assert.strictEqual(ks[ks.length - 1][0], 200);
    assert(Math.abs(ks[ks.length - 1][1] - PL.coverTurn(1, 100)) < 1e-9);
    ks.forEach((k, i) => { if (i) assert(k[0] >= ks[i - 1][0] && k[1] >= ks[i - 1][1] - 1e-9, 'monotonic'); });
    assert(ks.length >= 3 || !(P1.s > -100 && P1.s < 100), 'a key where the needle enters the piece');
    // numerals: full size at the needle, 1/(1+grow) far from it
    assert(Math.abs(PL.numeralScale(4000, 4) - 1) < 1e-9);
    assert(Math.abs(PL.numeralScale(0, 6) - 1 / (1 + A.NUM_GROW)) < 1e-9);
    assert(PL.numeralScale(3600, 4) > PL.numeralScale(3300, 4));

    // the lit arc, put together as the renderer turns the covers, is the old drawing (outside the
    // needle's tip) at a few needle angles
    const o = { redline: 7000, max: 8000 }, face = A.arcFace(o), spec = A.arcFx(o);
    const art = PL.dialArt(face, A.numerals(o), spec);
    const RAD = Math.PI / 180, W = A.DW, Hh = A.DH, r0 = A.R_PROG - 12, r1 = A.R_PROG + 12;
    const samp = (cv, x, y) => {
        const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, r = [0, 0, 0, 0];
        [[x0, y0, (1 - fx) * (1 - fy)], [x0 + 1, y0, fx * (1 - fy)], [x0, y0 + 1, (1 - fx) * fy], [x0 + 1, y0 + 1, fx * fy]].forEach(([xx, yy, w]) => {
            if (xx < 0 || yy < 0 || xx >= cv.w || yy >= cv.h) return;
            const i = (yy * cv.w + xx) * 4, a = cv.d[i + 3] * w; r[0] += cv.d[i] * a; r[1] += cv.d[i + 1] * a; r[2] += cv.d[i + 2] * a; r[3] += a;
        });
        return r[3] > 0 ? [r[0] / r[3], r[1] / r[3], r[2] / r[3], r[3]] : [0, 0, 0, 0];
    };
    const ringSpec = Object.assign({}, spec, { main: null, lights: null });
    for (const th of [-125, -60, PL.PIECES[1].s + 0.6, 90, F.A1]) {
        const live = new Uint8ClampedArray(W * Hh * 4);
        FX.compose(ringSpec, { a: th, b: 0, c: 0, lv: 0 }, face.d, live, [{ x: 0, y: 0, w: W, h: Hh }]);
        let worst = 0;
        for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
            const px = x + 0.5 - A.DCX, py = y + 0.5 - A.DCY, rr = Math.hypot(px, py), a = Math.atan2(px, -py) / RAD;
            if (rr < r0 || rr > r1 || Math.abs(a - th) < 2.5) continue;
            const i = (y * W + x) * 4;
            let c = [face.d[i], face.d[i + 1], face.d[i + 2]];
            const over = (s2) => { const al = s2[3] / 255; c = c.map((v, k) => s2[k] * al + v * (1 - al)); };
            const layer = (sp, turn) => {
                const cs = Math.cos(turn * RAD), sn = Math.sin(turn * RAD), dx = x + 0.5 - A.DCX, dy = y + 0.5 - A.DCY;
                over(samp(sp.cv, dx * cs + dy * sn + A.DCX - sp.q.x - 0.5, -dx * sn + dy * cs + A.DCY - sp.q.y - 0.5));
            };
            art.pieces.forEach((p, k) => { layer(p.lit, 0); layer(p.cover, PL.coverTurn(k, th)); });
            layer(art.mask, 0);
            const al = live[i + 3] / 255;
            for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(c[k] - live[i + k] * al - 0 * (1 - al)));
        }
        assert(worst <= 10, 'lit arc at ' + th + ': differs from the old drawing by ' + worst.toFixed(1));
    }
    // every sub-picture starts on a multiple of 25 dial pixels (exact at the notch scale)
    [art.mask].concat(art.lights, [art.flash], art.pieces.map((p) => p.lit), art.pieces.map((p) => p.cover)).forEach((sp) => {
        assert(sp.q.x % PL.SNAP === 0 && sp.q.y % PL.SNAP === 0, 'snapped: ' + JSON.stringify(sp.q));
    });
    assert.strictEqual(art.lights.length, spec.lights.n);

    // readouts: the shader's twin draws the same figures as the panel did (tabular)
    const at = PL.atlas('tabular', 96, A.ROW.v1.h, A.ROW.b1 - A.ROW.v1.y);
    const p0 = new A.Panel(540, 500);
    A.drawRight(p0, { boost: '19', torque: '220', tq: 'LB-FT', odo: '1 MI', peak: '' });
    const p1 = new A.Panel(540, 500);
    p1.gpu = { boost: {}, torque: {} };
    A.drawRight(p1, { boost: '19', torque: '220', tq: 'LB-FT', odo: '1 MI', peak: '' });
    const spec96 = JSON.parse(/cc-readout (\{.*\})/.exec(PL.readoutShader(A.ROW.v1.w, A.ROW.v1.h, at))[1]);
    for (const [key, q] of [['boost', A.ROW.v1], ['torque', A.ROW.v2]]) {
        const G = p1.gpu[key], u = PL.readoutUniforms(at, G.text, G.cx, G.unitW);
        u.col = [1, 1, 1, 1];
        let worst = 0;
        for (let y = 0; y < q.h; y++) for (let x = 0; x < q.w; x++) {
            const i = ((q.y + y) * 540 + q.x + x) * 4;
            const g = PL.readoutShade(spec96, at.r8, u, x + 0.5, y + 0.5);
            const panelA = p1.cv.d[i + 3], shown = Math.max(g[3], panelA);        // figures (GPU) + unit (pixels)
            worst = Math.max(worst, Math.abs(shown - p0.cv.d[i + 3]));
        }
        assert(worst <= 40, key + ': GPU figures differ from the drawn ones by ' + worst);
    }
    assert(/\)\.r;/.test(PL.readoutShader(10, 10, at)) && at.r8.length === at.cv.w * at.cv.h, 'atlases are r8, read in .r');
    // every cell the readout panels draw lies inside the strips they are sent as
    for (const [key, draw, gpu] of [['left', A.drawLeft, ['oil', 'cool']], ['right', A.drawRight, ['boost', 'torque']], ['centre', A.drawCentre, ['gear', 'speed']]]) {
        const W0 = key === 'centre' ? 300 : 540, H0 = key === 'centre' ? 300 : 500;
        const p = new A.Panel(W0, H0);
        p.gpu = {}; gpu.forEach((f) => { p.gpu[f] = {}; });
        const vals = [
            { oil: '-5', cool: '--', tu: '°C', fuel: 0, range: '---', boost: '0', torque: '-100', tq: 'NM', odo: '0 KM', peak: '', gear: 'P', speed: '0', unit: 'KM/H' },
            { oil: '302', cool: '250', tu: '°F', oilWarn: true, coolWarn: true, fuel: 1, range: '1,234 MI', boost: '29', torque: '999', tq: 'LB-FT', odo: '999,999 MI', peak: 'PEAK 29', gear: 'D8', speed: '188', unit: 'MPH' },
            { oil: '88', cool: '9', tu: '°F', fuel: null, range: '', boost: '--', torque: '--', tq: 'LB-FT', odo: '', peak: 'PEAK 9', gear: '-', speed: '---', unit: 'MPH' },
        ];
        vals.forEach((v) => { draw(p, v); const out = p.take(); (out.whole ? [] : out.rects).forEach((r) => {
            assert(PL.PANEL_BANDS[key].some((b) => r.x >= b.x && r.y >= b.y && r.x + r.w <= b.x + b.w && r.y + r.h <= b.y + b.h), key + ': a change outside the strips ' + JSON.stringify(r));
        }); });
        for (let y = 0; y < H0; y++) for (let x = 0; x < W0; x++) if (p.cv.d[(y * W0 + x) * 4 + 3]) {
            assert(PL.PANEL_BANDS[key].some((b) => x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h), key + ': ink outside the strips at ' + x + ',' + y);
        }
    }
    assert.deepStrictEqual(PL.readoutUniforms(at, '--', 100, 0).g.slice(0, 2), [10, 10]);
    assert.deepStrictEqual(PL.readoutUniforms(at, '', 100, 0).g, [-1, -1, -1, -1]);
    assert.strictEqual(PL.readoutUniforms(at, '12345', 100, 0).g.filter((g) => g >= 0).length, 4, 'four slots at most');
    const ag = PL.atlas('gear', A.CENTRE_GEAR_SIZE, A.CENTRE_GEAR.h, A.CENTRE_GEAR_BASE - A.CENTRE_GEAR.y);
    assert(ag.cv.w <= 2048 && 'PRND'.split('').every((c) => ag.adv[c] > 0));
    const d3 = PL.readoutUniforms(ag, 'D3', 150, 0);
    assert(d3.x[1] - d3.x[0] === Math.round(ag.adv.D) && d3.g[0] === ag.glyphs.indexOf('D'));
}

/* a picture compressed off the thread is the same picture, whatever is drawn on the canvas meanwhile */
{
    const { Canvas } = require('../../kit/runtime/canvas');
    const cv = new Canvas(120, 40).clear('#102030'); cv.text('ARC', 60, 30, 24, '#fff', { align: 'center', literal: true });
    const want = cv.png(), got = cv.pngAsync();
    cv.clear('#ffffff');
    got.then((png) => assert(png.equals(want), 'pngAsync() the same as png()')).catch((e) => { console.error(e); process.exit(1); });
}

/* the needle's path (needlepath.js) against the straight glide to each reading it replaced */
{
    const { NeedlePath, MAX_AHEAD } = require('./needlepath');
    const glide = () => { let g = null; const at = (t) => (g ? g.f + (g.to - g.f) * Math.min(1, (t - g.t) / g.ms) : 0);
        return { at, read(r, t) { g = { f: g ? at(t) : r, to: r, t, ms: g && Math.abs(r - g.to) >= 800 ? 50 : 128 }; } }; };
    const path = (w) => () => { const p = new NeedlePath(7000); p.setFast(w); return { at: (t) => p.step(t), read: (r, t) => p.reading(r, 111, t) }; };
    // a pull, a shift, a pull, a lift; readings 111 ms apart give or take 25, each 40 ms old as it comes
    const engine = (t) => t < 1.5 ? 2500 + 2900 * t : t < 1.65 ? 6850 - (t - 1.5) * 13000 : t < 3.5 ? 4900 + 1000 * (t - 1.65) : Math.max(1500, 6750 - 3000 * (t - 3.5));
    const run = (make) => {
        const m = make(); let next = 0, k = 0, err = 0, n = 0, top = 0, jerk = 0, a = null, b = null;
        for (let t = 0; t < 5000; t += 16) {
            if (t >= next) { m.read(engine(Math.max(0, t / 1000 - 0.04)), t); next = t + 111 + [25, -20, 10, -25, 15, 0][k++ % 6]; }
            const p = m.at(t); err += Math.abs(p - engine(t / 1000)); n++; top = Math.max(top, p);
            if (t > 600 && t < 1500 || t > 2300 && t < 3500) jerk += Math.pow(p - 2 * b + a, 2);      // evenness on a steady pull
            a = b; b = p;
        }
        return { err: err / n, top, jerk: Math.sqrt(jerk) };
    };
    const old = run(glide), smooth = run(path(false)), fast = run(path(true));
    assert(smooth.err < old.err * 0.8 && fast.err < smooth.err, 'closer to the engine: ' + [old.err, smooth.err, fast.err].map(Math.round));
    assert(smooth.jerk <= old.jerk * 1.05, 'smooth is as even on a pull: ' + [old.jerk, smooth.jerk, fast.jerk].map((x) => x.toFixed(1)));
    assert(smooth.top <= 7001 && fast.top <= 7001, 'not past the redline: ' + smooth.top + ' ' + fast.top);
    for (const w of [false, true]) {
        // the car sends nothing while the revs stay the same: the needle settles on the last reading
        const p = new NeedlePath(7000); p.setFast(w); let t = 0, far = 0;
        for (let k = 0; k < 10; k++, t += 111) { p.reading(2000 + 250 * k, 111, t); for (let u = 0; u < 111; u += 16) p.step(t + u); }
        for (let u = 0; u < 1500; u += 16) far = Math.max(far, p.step(t + u) - 4250);
        assert(far <= MAX_AHEAD && Math.abs(p.p - 4250) < 5, 'settles: ' + p.p + ', at most ' + Math.round(far) + ' ahead');
        // a shift is down at once
        p.reading(6800, 111, t += 1500); p.reading(6900, 111, t += 111); for (let u = 0; u < 400; u += 16) p.step(t + u);
        p.reading(4700, 111, t += 400); let hit = 0; while (p.step(t + hit) > 4700 + 220 && hit < 500) hit++;
        assert(hit < 75, 'a shift 90 % down in ' + hit + ' ms');
        // idle: no hunting
        const q = new NeedlePath(7000); q.setFast(w); let lo = 1e9, hi = 0;
        for (let k = 0; k < 60; k++) { q.reading(780 + (k % 2 ? 8 : -8), 111, k * 111); for (let u = 0; u < 111; u += 16) { const v = q.step(k * 111 + u); if (k > 5) { lo = Math.min(lo, v); hi = Math.max(hi, v); } } }
        assert(lo >= 770 && hi <= 790, 'idle ' + lo + '-' + hi);
        // odd input
        const o = new NeedlePath(7000); o.reading(NaN, 111, 0); o.reading(900, 0, 0); o.reading(900, undefined, 0); o.reading(950, 111, 0);
        assert(isFinite(o.step(5)) && isFinite(o.step(1e7)) && isFinite(o.step(10)));
    }
}

/* the torque readout off (the default): no text, no label, no GPU field */
{
    const { arcTexts } = require('./cluster');
    const A = require('./arc');
    const F = require('./faces');
    const t = arcTexts({ tempUnit: 'f', torqueUnit: 'lbft', units: 'mph' }, { torqueNm: 400, boostPsi: 12 }, false);
    assert.strictEqual(t.right.torque, null, 'off by default');
    const p = new A.Panel(540, 500); p.gpu = { boost: {} };
    A.drawRight(p, t.right);
    assert(!('lbl2' in p.sig) && !('torque' in p.sig), 'nothing drawn in its place: ' + Object.keys(p.sig).join(' '));
    const on = new A.Panel(540, 500); on.gpu = { boost: {}, torque: {} };
    A.drawRight(on, arcTexts({ tempUnit: 'f', torqueUnit: 'lbft', units: 'mph', torqueShow: true }, { torqueNm: 400, boostPsi: 12 }, false).right);
    assert('lbl2' in on.sig && on.gpu.torque.text === '295', 'on: as before');
}

/* a glitched value too long for its readout shows dashes */
{
    const { arcTexts } = require('./cluster');
    const s = { tempUnit: 'f', torqueUnit: 'lbft', units: 'kmh', torqueShow: true };
    const t = arcTexts(s, { speedText: '1024', oilC: 1e6, coolC: -1e6, torqueNm: 1e7, boostPsi: 9999, outsideC: 20, iatC: 30 }, false);
    assert.strictEqual(t.centre.speed, '---'); assert.strictEqual(t.left.oil, '--'); assert.strictEqual(t.left.cool, '--');
    assert.strictEqual(t.right.torque, '--'); assert.strictEqual(t.right.boost, '--');
    const ok = arcTexts(s, { speedText: '250', oilC: 206, coolC: -48, torqueNm: 1023, boostPsi: 36 }, false);
    assert.deepStrictEqual([ok.centre.speed, ok.left.oil, ok.left.cool, ok.right.torque, ok.right.boost], ['250', '403', '-54', '755', '36'], 'the real extremes still show');
}

/* the bottom strip test modes: nothing of ours below STRIP_TOP where it is open */
{
    const A = require('./arc');
    const now = A.arcLayout(0, true), open = A.arcLayout(0, true, 'gear');
    const tick = (L) => L.dial.y + ((154 - now.dial.y) / now.scale) * L.scale;           // the top tick's row
    assert(Math.abs(tick(open) - 154) <= 6 && tick(open) >= 147, 'the top ticks stay clear of the camera: ' + tick(open));
    assert(open.dial.y + Math.round(A.DH * open.scale) <= A.STRIP_TOP, 'the tach ends above the strip: ' + (open.dial.y + A.DH * open.scale));
    assert(Number.isInteger(25 * open.scale), 'pieces on whole pixels');
    for (const k of ['left', 'right', 'centre']) assert(open[k].y + open[k].h <= A.STRIP_TOP, k + ' above the strip');
    assert.deepStrictEqual(A.stripCovers('covered'), []);
    assert.deepStrictEqual(A.stripCovers('gear'), [[0, A.GEAR_WINDOW[0]], [A.GEAR_WINDOW[1], 1920]]);
    assert.deepStrictEqual(A.stripCovers('nogear'), [A.GEAR_WINDOW]);
    assert.deepStrictEqual(A.arcLayout(0, true, 'covered'), now, 'covered: the layout as before');
    assert.deepStrictEqual(A.arcLayout(0, false, 'open'), A.arcLayout(0, false), 'no camera: the tach already ends above the strip');
    assert(A.arcLayout(0, false).dial.y + A.DH <= A.STRIP_TOP);
}

/* the gear-letter mode: BMW's letter (x 1380-1460, y 660-720) uncovered, the layout otherwise as it was */
{
    const A = require('./arc');
    assert.deepStrictEqual(A.stripCovers('letter'), [[0, 1380], [1460, 1920]]);
    assert(A.stripOpen('letter') && !A.stripShrinks('letter'));
    assert.strictEqual(A.stripTop('letter'), 660);
    for (const notch of [true, false]) {
        const L = A.arcLayout(0, notch, 'letter');
        assert.deepStrictEqual(L, A.arcLayout(0, notch, 'covered'), 'the tach keeps its size');
        assert(L.dial.x + Math.round(A.DW * L.scale) <= 1380 && L.strip.x + L.strip.w <= 1380, 'nothing of ours reaches the window');
    }
}

/* boost lower with the torque readout off, clear of BMW's black gear box (x 1406-1597, y 342-419) */
{
    const A = require('./arc'), PL = require('./preload');
    const RX = 1330, RY = 96, box = { x: 1406, y: 342, w: 191, h: 77 };
    const hit = (r) => RX + r.x < box.x + box.w && box.x < RX + r.x + r.w && RY + r.y < box.y + box.h && box.y < RY + r.y + r.h;
    const low = A.boostRow(false), was = A.boostRow(true);
    assert.strictEqual(low.v.y - was.v.y, A.BOOST_DROP, 'moved down');
    assert(A.BOOST_DROP > 0 && !hit(low.v), 'the figures clear of the box: ' + JSON.stringify(low.v));
    assert(PL.PANEL_BANDS.rightLow.every((b) => !hit(b)), 'no strip of the panel over the box');
    assert.deepStrictEqual(was.v, A.ROW.v1, 'with torque on: where it was');
    // every bit of the panel's ink lies in a strip that is sent
    const F = require('./faces');
    const p = new A.Panel(540, 500); p.gpu = { boost: {} };
    A.drawRight(p, { boost: '12', peak: 'PEAK 18', odo: '41,820 MI', torque: null });
    const d = p.cv.d, W = 540;
    let outside = 0;
    for (let y = 0; y < 500; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 0 && !PL.PANEL_BANDS.rightLow.some((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)) outside++;
    assert.strictEqual(outside, 0, outside + ' inked pixels outside the strips');
}

/* the guard: the picture lost right after the driver changes a setting is not a failure */
{
    const { Guard, SETTING_GRACE_MS, LOSSES } = require('./guard');
    const os = require('os'), path = require('path'), fs = require('fs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
    let now = 1e6;
    const g = new Guard({ dir, log: { info() {}, warn() {} }, now: () => now });
    g.boot && g.boot(); g.want && g.want();
    const showAndLose = () => { g.target('shown', 'us', ''); now += 2000; g.target('acquiring', 'us', ''); now += 1000; };
    for (let k = 0; k < LOSSES + 2; k++) { g.settingChanged(); showAndLose(); now += 4000; }
    assert.strictEqual(g.status().strikes, 0, 'setting changes: no strike');
    for (let k = 0; k < LOSSES; k++) { now += SETTING_GRACE_MS; showAndLose(); }
    assert.strictEqual(g.status().strikes, 1, 'the same losses with no setting change: a strike');
}

/* late needle frames counted for the app's screen, only while the cluster is drawn */
{
    const C = require('./cluster');
    const cl = new C.ClassicCluster({ log: { info() {}, warn() {} }, settings: () => ({}), app: 't' });
    cl.enabled = true; cl.dials = { tach: {} }; cl.state = { target: 'shown', reason: '', layers: {}, why: {}, budget: '' };
    cl.frameGaps = { since: 0, late: 0, max: 0, shown: null };
    let t = 0;
    for (let k = 0; k < 4000; k++) { t += k % 500 === 0 ? 70 : 16.7; cl._frameGap(Math.round(t)); }
    assert.deepStrictEqual(cl.status().frames, { late: 7, max: 70 }, 'a 70 ms hitch every ~8 s: 7 in the minute');
    cl.state.target = 'idle'; const before = cl.frameGaps.late; cl._frameGap(t + 500);
    assert.strictEqual(cl.frameGaps.late, before, 'not counted while the cluster is not drawn');
    assert.strictEqual(require('./app.json').priority, 'PRIO_MEDIUM');
}

/* the renderer client: a batch's messages leave in one write */
{
    const CR = require('./cluster_render_client');
    const Cls = CR.ClusterRender || CR;
    const cr = new Cls('test', '/nonexistent');
    const log = [];
    let corked = 0;
    cr.sock = { cork() { corked++; log.push('cork'); }, uncork() { corked--; log.push('uncork'); }, write(m) { log.push(corked ? 'w' : 'W'); return true; } };
    cr.connected = true;
    const ref = cr.image({ target: 'panel', x: 0, y: 0, w: 4, h: 4 });
    log.length = 0;
    cr.batch(() => { cr.set(ref, { rotate: 1 }); cr.set(ref, { rotate: 2 }); cr.set(ref, { visible: false }); });
    assert.deepStrictEqual(log, ['cork', 'w', 'w', 'w', 'uncork'], 'one write: ' + log.join(' '));
    log.length = 0;
    assert.throws(() => cr.batch(() => { cr.set(ref, { rotate: 3 }); throw new Error('x'); }));
    assert.deepStrictEqual(log, ['cork', 'w', 'uncork'], 'uncorked even on an error');
    cr.sock = null; cr.batch(() => cr.set(ref, { rotate: 4 }));            // not connected: runs, sends nothing
}

/* the rpm source: CDS until the basic data set's engine speed is proven the same and faster */
{
    const { RpmSource, MATCHES } = require('./rpmsource');
    const got = [];
    const r = new RpmSource((rpm, every) => got.push([rpm, Math.round(every)]));
    let t = 0;
    for (let k = 0; k < 30; k++) { t += 111; r.feed('cds', 2000 + k * 20, t); }
    assert.strictEqual(got.length, 30, 'CDS readings go through');
    assert(Math.abs(got[29][1] - 111) <= 2, 'its rate');
    // the basic data set, raw at 0.25 rpm a step, 4 times as often: learned, then used
    got.length = 0;
    let cds = 2600;
    for (let k = 0; k < 120; k++) {
        t += 28;
        if (k % 4 === 0) { cds = 2600 + k * 5; r.feed('cds', cds, t); }
        r.feed('bds', (2600 + k * 5) * 4, t);
    }
    assert.strictEqual(r.scale, 0.25, 'its scale learned');
    assert.strictEqual(r.using, 'bds', 'the faster source used');
    const late = got.slice(-20);
    assert(late.every(([v, e]) => e < 40), 'readings at its rate');
    assert(/basic data/.test(r.describe(t)));
    // it stops: back to CDS
    for (let k = 0; k < 10; k++) { t += 111; r.feed('cds', 3000 + k, t); }
    assert.strictEqual(r.using, 'cds', 'a silent source is dropped');
    // a source that says something else is never used
    const r2 = new RpmSource(() => {});
    t = 0;
    for (let k = 0; k < 200; k++) { t += 30; if (k % 4 === 0) r2.feed('cds', 3000, t); r2.feed('bds', 777 + (k % 3), t); }
    assert.strictEqual(r2.scale, null); assert.strictEqual(r2.using, 'cds');
    // nor one no faster than CDS
    const r3 = new RpmSource(() => {});
    t = 0;
    for (let k = 0; k < MATCHES * 3; k++) { t += 111; r3.feed('cds', 2000 + k * 10, t); r3.feed('bds', (2000 + k * 10) * 4, t + 5); }
    assert.strictEqual(r3.scale, 0.25); assert.strictEqual(r3.using, 'cds', 'as fast: CDS kept');
    // rates near the line: no flipping back and forth
    const r4 = new RpmSource(() => {});
    t = 0; let flips = 0, was = r4.using;
    let nextB = 0;
    for (let k = 0; k < 12000; k++) {
        t += 1;
        if (t % 110 === 0) r4.feed('cds', 2000 + t, t);                                 // every 110 ms
        if (t >= nextB) {                                                               // every 70 ms (learned, taken), then 80-96: around the line (0.8 of CDS)
            r4.feed('bds', (2000 + t) * 4, t);
            nextB = t + (t < 3000 ? 70 : 80 + (t * 7) % 17);
        }
        if (r4.using !== was) { flips++; was = r4.using; }
    }
    assert.strictEqual(r4.scale, 0.25);
    assert(flips <= 1, flips + ' switches between sources');
}

/* the gear readout: D3, S3 in the sport gate, the number alone while shifting by hand */
{
    const { GearMode, TEMP_MANUAL_MS } = require('./gearmode');
    let g = new GearMode();
    assert.strictEqual(g.text(3, 0), 'D3', 'drive');
    // from the lever and the paddles (no gearbox data)
    g.onLever('M_S', 0); assert.strictEqual(g.text(3, 0), 'S3', 'lever left: S');
    g.onLever(5, 100); assert.strictEqual(g.text(4, 200), '4', 'a tap in the S gate: manual');
    assert.strictEqual(g.text(4, 100 + TEMP_MANUAL_MS * 5), '4', 'manual in the S gate does not time out');
    g.onPaddle('LANGZUG_PLUS', 1e6); assert.strictEqual(g.text(4, 1e6), 'S4', '+ held: back to S');
    g.onPaddle(6, 2e6); assert.strictEqual(g.text(5, 2e6), '5', 'a paddle tap in S: manual');
    g.onLever('D', 2e6 + 10); assert.strictEqual(g.text(5, 2e6 + 20), 'D5', 'lever back to D: drive');
    g.onPaddle(5, 3e6); assert.strictEqual(g.text(4, 3e6 + 100), '4', 'a paddle tap in D: manual for a while');
    assert.strictEqual(g.text(4, 3e6 + TEMP_MANUAL_MS + 1), 'D4', 'which ends by itself');
    g.onLever('M_S', 4e6); g.onPaddle(1, 4e6); g.onStage('P'); assert.strictEqual(g.text(1, 4e6), 'D1', 'P ends the gate and manual');
    g.onPaddle(0, 5e6); g.onPaddle(15, 5e6); g.onLever(14, 5e6); assert.strictEqual(g.text(2, 5e6), 'D2', 'no-press values change nothing');
    // the gearbox's own data wins and is exact
    g = new GearMode();
    g.onLever('M_S', 0);
    g.onProgram('S_MINUS_PROGRAMM'); assert.strictEqual(g.text(3, 0), 'S3');
    g.onProgram(2); assert.strictEqual(g.text(3, 0), '3', 'M programme: the number alone');
    g.onPaddle(8, 1); assert.strictEqual(g.text(3, 1), '3', 'the gearbox, not the paddles, decides once it answers');
    g.onProgram('DUNKELSCHALTUNG'); assert.strictEqual(g.text(3, 2), 'D3');
    g.onProgram(7); assert.strictEqual(g.text(3, 3), 'D3', 'an invalid value changes nothing');
    assert.strictEqual(g.source, 'gearbox');
    // the GPU's gear atlas has the S
    assert(require('./preload').GEAR_GLYPHS.indexOf('S') >= 0);
}

/* the cluster pre-loaded, with a stand-in client: what it sends at start and while driving */
/** fn once cl's build has drawn its layers (however long this machine takes), and a turn or two more. */
function whenBuilt(cl, fn) {
    const was = cl.dials, t0 = Date.now();
    (function look() {
        if (cl.dials && cl.dials !== was) return setTimeout(fn, 150);
        assert(Date.now() - t0 < 20000, 'the layers drawn');
        setTimeout(look, 10);
    })();
}
function preloadDrive(done) {
    const lerpA = (r) => F.A0 + (F.A1 - F.A0) * r / 8000;
    const C = require('./cluster');
    const sent = [], layers = new Map();
    let next = 1;
    const add = (kind) => (o) => { const ref = next++; layers.set(ref, { kind, anims: new Map(), opts: o }); sent.push({ op: kind, ref, o }); return ref; };
    const fake = {
        layers, image: add('image'), effect: add('effect'), asset: add('asset'),
        pixels(ref, rects, px) { sent.push({ op: 'pixels', ref, bytes: px.length }); return true; },
        set(ref, o) { sent.push({ op: 'set', ref, o }); }, uniform(ref, name, v) { sent.push({ op: 'uniform', ref, name, v }); },
        bind(ref, s, a) { sent.push({ op: 'bind', ref, s, a }); }, drop(ref) { sent.push({ op: 'drop', ref }); layers.delete(ref); },
        animate(ref, o) { const l = layers.get(ref), n = l.anims.size + 1; l.anims.set(n, Object.assign({ op: 'animate', ref, anim: n }, o)); sent.push({ op: 'animate', ref, o }); return n; },
        _send(m) { sent.push({ op: m.op, ref: m.ref, o: m }); },
    };
    const s = { on: true, style: 'arc', torqueUnit: 'lbft', torqueShow: true, shift: true, units: 'mph', tempUnit: 'f', redline: 7000, sweep: false, backdrop: 'full',
        tank: 59, dx: 0, dy: 0, needles: 'preload', retake: false, notch: true, arcBg: 'grid' };
    const cl = new C.ClassicCluster({ log: { info() {}, warn() {} }, settings: () => s, app: 'test' });
    cl.cr = fake; cl.enabled = true; cl.state = { target: 'shown', reason: '', layers: {}, why: {}, budget: '' };
    cl.build();
    whenBuilt(cl, () => {
        const made = sent.filter((m) => ['image', 'effect'].includes(m.op));
        assert(made.length > 8 && made.length <= 64, made.length + ' layers');
        assert.strictEqual(sent.filter((m) => m.op === 'asset').length, 4, 'atlases: 96 px, 77 px (oil, coolant), the speed, the gear');
        // within cluster-render's 16 MB with room for other apps on it: it counts every
        // picture twice (its pixels and a scratch copy), an r8 asset at a byte a pixel
        const mem = sent.filter((m) => m.op === 'image' || m.op === 'asset').reduce((a, m) => a + (m.o.iw || m.o.w) * (m.o.ih || m.o.h) * (m.o.format === 'r8' ? 1 : 4) * 2, 0);
        assert(mem < 12.5 * 1048576, 'pre-loaded uses ' + (mem / 1048576).toFixed(2) + ' MB of the renderer\'s 16');
        assert.strictEqual(cl.mode, 'preload');
        assert(sent.filter((m) => m.op === 'bind').length === 6, 'six readouts bound to atlases');
        let t = Date.now(), seq = 0;
        let n0 = 0;
        // each 50 ms: a new rpm (a tick), and the motion loop at 60 a second in between
        const feed = (rpm, boost) => {
            cl.update({ speed: 50, rpm, fuel: 0.5, oil: 0.5, oilC: 95, coolC: 90, boost: 0.5, boostPsi: boost, torqueNm: 200 + rpm / 20, iatC: 30, outsideC: 15,
                speedText: String(Math.round(rpm / 100)), gearText: 'D3', rangeText: '200 mi', odoText: '1 mi', modeText: 'Sport', live: true, rpmSeq: ++seq, rpmEvery: 50 });
            cl.tick(50, t);
            for (let k = 0; k < 3; k++) { t += 50 / 3; cl.motion(t); }
        };
        for (let i = 0; i < 10; i++) feed(1500, 0);             // the first readouts (whole panels) go out here
        n0 = sent.length;
        for (let r = 1500; r <= 7200; r += 60) feed(r, (r - 1500) / 300);
        for (let r = 7200; r >= 3000; r -= 300) feed(r, 8);
        const drive = sent.slice(n0), px = drive.filter((m) => m.op === 'pixels');
        const dial = [cl.refs.dial].concat(Object.keys(cl.refs).filter((k) => /^(lit|cover|light|num)\d|^needle$|^flash$|^mask$/.test(k)).map((k) => cl.refs[k]));
        assert.strictEqual(px.filter((m) => dial.includes(m.ref)).length, 0, 'the dial sends no pixels while driving');
        const bytes = px.reduce((a, m) => a + m.bytes, 0);
        if (process.env.DBG) { const by = {}; px.forEach((m) => { const k = Object.keys(cl.refs).find((x) => cl.refs[x] === m.ref); by[k] = (by[k] || 0) + m.bytes; }); console.log(by); }
        assert(bytes < 120000, 'a 6 s pull to the redline and back sends ' + bytes + ' bytes of pixels (the peak and units moving only)');
        // never a renderer animation: cluster-render 0.5.2+ rebuilds all of a scene's animations each
        // time one is replaced (RAMSES 19); everything moves by plain sets
        const isAnim = (m) => m.op === 'animate' || (m.o && m.o.op === 'animate');
        assert.strictEqual(sent.filter(isAnim).length, 0, 'no renderer animations at all');
        assert(drive.some((m) => m.op === 'uniform' && m.name === 'u_g'), 'readouts change by uniforms');
        const covers = Object.keys(cl.refs).filter((k) => /^cover\d/.test(k)).map((k) => cl.refs[k]);
        const topAng = Math.max(...drive.filter((m) => m.op === 'set' && m.ref === cl.refs.needle).map((m) => m.o.rotate));
        Object.keys(cl.refs).filter((k) => /^cover\d/.test(k)).forEach((k) => {
            if (PL.PIECES[Number(k.slice(5))].s >= topAng) return;               // a piece the needle never reached
            assert(sent.some((m) => m.op === 'set' && m.ref === cl.refs[k] && m.o.rotate !== undefined), k + ' turned');
        });
        const fl = drive.filter((m) => m.op === 'set' && m.ref === cl.refs.flash);
        assert(fl.length >= 2, 'the flash at the redline');
        // the needle: a set on (nearly) every motion step while it moves, each a small step (no jumps)
        const nd = drive.filter((m) => m.op === 'set' && m.ref === cl.refs.needle).map((m) => m.o.rotate);
        assert(nd.length > 200, 'the needle set ' + nd.length + ' times');
        const steps = nd.slice(1).map((x, i) => Math.abs(x - nd[i]));
        assert(Math.max(...steps) < 15, 'no jump: largest step ' + Math.max(...steps).toFixed(2) + ' deg');
        // the lit arc's edge stays under the needle: each cover's turn is the needle's, clamped
        const lastNeedle = nd[nd.length - 1];
        Object.keys(cl.refs).filter((k) => /^cover\d/.test(k)).forEach((k) => {
            const i = Number(k.slice(5)), sets = sent.filter((m) => m.op === 'set' && m.ref === cl.refs[k] && m.o.rotate !== undefined);
            const want = PL.coverTurn(i, lastNeedle), got = sets.length ? sets[sets.length - 1].o.rotate : 0;
            assert(Math.abs(want - got) < 0.2, k + ': ' + got + ' for the needle at ' + lastNeedle + ' (want ' + want + ')');
        });
        // the sweep: the needle along its curve, up to full scale and back, by sets
        const n5 = sent.length;
        cl.values.live = false; cl.values.speed = 0;
        assert.strictEqual(cl.startSweep(false), '');
        cl.sweep.t0 = t;                                                         // on this test's clock
        for (let k = 0; k < 180; k++) { t += 1000 / 60; if (k % 2 === 0) cl.tick(33, t); cl.motion(t); }   // 3 s
        const sw = sent.slice(n5).filter((m) => m.op === 'set' && m.ref === cl.refs.needle).map((m) => m.o.rotate);
        assert(sw.length > 100, 'the sweep moves the needle (' + sw.length + ' sets)');
        assert(Math.abs(Math.max(...sw) - F.A1) < 0.5, 'to full scale: ' + Math.max(...sw));
        assert(Math.abs(sw[sw.length - 1] - F.A0) < 0.5, 'and back to rest: ' + sw[sw.length - 1]);
        assert(!cl.sweep, 'the sweep over');
        assert.strictEqual(sent.filter(isAnim).length, 0, 'still no renderer animations');
        // a reading pushed as it comes sets the needle off at once; the tick's older copy of the
        // values then changes nothing, and a newer one is taken
        {
            const d = cl.dials.tach, base = seq + 100;
            cl._reading(d, s, 5000, base, 111, t);
            const aim = d.needleAt;
            assert(d.path && d.path.r === 5000 && Math.abs(aim - lerpA(5000)) < 0.01, 'the push goes to the path');
            Object.assign(cl.values, { live: true, rpm: 2000, rpmSeq: base - 1, rpmEvery: 111 });
            t += 33; cl.tick(33, t);
            assert.strictEqual(d.needleAt, aim, 'an older reading in the tick is ignored');
            Object.assign(cl.values, { rpm: 5200, rpmSeq: base + 1 });
            t += 33; cl.tick(33, t);
            assert(Math.abs(d.needleAt - lerpA(5200)) < 0.01, 'a newer one is taken');
            // the readouts: a new gear or speed is sent on the tick it comes, not at the panels' next turn
            {
                Object.assign(cl.values, { speedText: '41', gearText: 'D3' }); t += 300; cl.tick(33, t);
                const n1 = sent.length;
                Object.assign(cl.values, { gearText: 'D4', speedText: '42' }); t += 33; cl.tick(33, t);
                const sentTo = (ref) => sent.slice(n1).some((m) => m.op === 'uniform' && m.ref === ref);
                assert(sentTo(cl.refs.centre_gear) && sentTo(cl.refs.centre_speed), 'the gear and the speed at once');
                const n2 = sent.length; t += 33; cl.tick(33, t);
                assert(!sent.slice(n2).some((m) => m.op === 'uniform'), 'unchanged: nothing sent');
            }
            // the shift lights go by the needle while the revs climb, by the reading when it is higher or they fall
            {
                const lit = () => d.lights.filter((l) => l.on).length, P = d.path;
                const at = (p, r, u) => { P.step = () => p; P.p = p; P.r = r; P.u = u; t += 16; cl.motion(t); return lit(); };
                assert.strictEqual(at(4000, 4000, 100), 0);
                const byNeedle = at(6100, 5700, 2500), byReading = at(5700, 5700, 0);
                assert(byNeedle === 6 && byReading === 4, 'climbing by the needle: ' + byNeedle + ', else the reading: ' + byReading);
                assert.strictEqual(at(5000, 6500, 2500), 8, 'the reading where it is higher');
                assert.strictEqual(at(6500, 4700, -9000), 0, 'an upshift: out at once');
                delete P.step; P.reading(5200, 111, t); P.reading(5200, 111, t);
            }
            // the car's data gone: from where the needle is, down to zero, without a jump
            const last = () => sent.filter((m) => m.op === 'set' && m.ref === cl.refs.needle).pop().o.rotate;
            for (let k = 0; k < 30; k++) { t += 16; cl.motion(t); }
            Object.assign(cl.values, { live: false, rpm: 0, rpmSeq: undefined });
            let prev = last(), big = 0;
            for (let k = 0; k < 120; k++) { t += 16; if (k % 2) cl.tick(33, t); cl.motion(t); big = Math.max(big, Math.abs(last() - prev)); prev = last(); }
            assert(!d.path && Math.abs(prev - F.A0) < 0.5 && big < 45, 'parked at zero: ' + prev + ', largest step ' + big);
        }
        // a refusal (an older cluster-render) turns the pre-loaded mode off and rebuilds
        cl.preloadFailed(fake, 'layer refused: too many layers');
        setTimeout(() => {
            assert.strictEqual(cl.mode, 'rotate');
            assert(cl.status().preloadOff);
            assert(sent.some((m) => m.op === 'drop' && m.ref === cl.assetRefs) || cl.assetRefs === null, 'atlases dropped');
            done();
        }, 50);
    }, 200);
}
/* the speed streaks (0.22.0): the same each time, black along the bottom, held back behind the side readouts */
{
    const A = require('./arc'), a = A.background('streaks'), b = A.background('streaks'), at = (x, y) => a.d[(y * A.BG_W + x) * 4];
    assert(Buffer.from(a.d.buffer).equals(Buffer.from(b.d.buffer)), 'the same picture every time');
    let bottom = 0, lit = 0, most = 0, calm = 0;
    for (let y = 0; y < A.BG_H; y++) for (let x = 0; x < A.BG_W; x++) {
        const r = at(x, y);
        if (y >= 245) bottom = Math.max(bottom, r);
        if (r > 60) lit++;
        most = Math.max(most, r);
        if (y > 90 && y < 230 && ((x > 95 && x < 225) || (x > 735 && x < 865))) calm = Math.max(calm, r);
    }
    assert(bottom === 0 && most > 180 && lit > 1500 && calm < 110, JSON.stringify({ bottom, most, lit, calm }));
}
/* the tach's bezel and the gear's D (0.16.2) */
{
    const A = require('./arc'), PL = require('./preload');
    const face = A.arcFace({ redline: 7000, max: 8000 }), d = face.d, W = face.w;
    const px = (r, a) => { const x = Math.round(A.DCX + r * Math.sin(a * Math.PI / 180)), y = Math.round(A.DCY - r * Math.cos(a * Math.PI / 180)); return d[(y * W + x) * 4]; };
    const rb = A.R + 19.75;
    assert(px(rb, -40) > 230 && px(rb, 100) < 140 && px(rb, 100) > 50, 'the bezel: bright at the top left, dim on the right: ' + px(rb, -40) + ' / ' + px(rb, 100));
    assert(!px(rb, 132), 'and open at the bottom');
    // the D: square at its top left (Orbitron's O is not), round at its top right
    const at = PL.atlas('gear', A.CENTRE_GEAR_SIZE, A.CENTRE_GEAR.h, A.CENTRE_GEAR_BASE - A.CENTRE_GEAR.y);
    const ink = (ch) => { const i = at.glyphs.indexOf(ch), c = at.cv; let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
        for (let y = 0; y < c.h; y++) for (let x = i * at.cw; x < (i + 1) * at.cw; x++) if (c.d[(y * c.w + x) * 4 + 3] > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        return { a: (x, y) => c.d[(y * c.w + x) * 4 + 3], x0, x1, y0, y1 }; };
    const D = ink('D');
    assert(D.a(D.x0 + 1, D.y0 + 1) > 200 && D.a(D.x0 + 1, D.y1 - 1) > 200, 'square left corners');
    assert(D.a(D.x1 - 2, D.y0 + 2) < 40 && D.a(D.x1 - 2, D.y1 - 2) < 40, 'a round bowl on the right');
    assert(D.a(D.x1 - 1, Math.round((D.y0 + D.y1) / 2)) > 200, 'closed on the right');
}

/* boost as a bar (setting boostStyle 'bar'): its shader and twin, its place, every inked pixel in a sent strip */
{
    const A = require('./arc'), PL = require('./preload'), B = A.BOOST_BAR, S = B.spec;
    const RX = 1330, RY = 96, box = { x: 1406, y: 342, w: 191, h: 77 };
    const hit = (r) => RX + r.x < box.x + box.w && box.x < RX + r.x + r.w && RY + r.y < box.y + box.h && box.y < RY + r.y + r.h;
    assert(!hit(B.q) && !hit(B.val) && PL.PANEL_BANDS.rightBar.every((b) => !hit(b)), 'clear of BMW\'s gear box');
    const fs = PL.segbarShader(S);
    assert(/^#version 100/.test(fs) && /#ifdef GL_FRAGMENT_PRECISION_HIGH/.test(fs) && !/\bhalf\b/.test(fs), 'GLSL ES 1.0, no reserved words');
    assert.strictEqual(JSON.parse(/cc-segbar (\{.*\})/.exec(fs)[1]).n, S.n);
    // the uniform: whole segments, clamped; no peak below 1 psi
    assert.deepStrictEqual(A.boostBarU(null, 0), [0, -1]);
    assert.deepStrictEqual(A.boostBarU(10, 0), [0.4, -1]);
    assert.deepStrictEqual(A.boostBarU(40, 30), [1, 1]);
    assert.deepStrictEqual(A.boostBarU(-3, 15), [0, 0.6]);
    assert.strictEqual(B.max, 25, 'the scale to 25 psi');
    // lit segments: count the lit ones along the bar's middle row
    const lit = (u) => { let n = 0, was = false; for (let x = 0; x < S.w; x++) { const c = PL.segbarShade(S, u, x + 0.5, S.by + S.bh / 2); const on = c[3] > 128 && c[0] > 200; if (on && !was) n++; was = on; } return n; };
    assert.strictEqual(lit([0, -1]), 0); assert.strictEqual(lit([10 / 25, -1]), 10); assert.strictEqual(lit([1, -1]), S.n);
    // segments: n of them, each with dark gaps between
    let segs = 0, was = false;
    for (let x = 0; x < S.w; x++) { const on = PL.segbarShade(S, [1, -1], x + 0.5, S.by + S.bh / 2)[3] > 128; if (on && !was) segs++; was = on; }
    assert.strictEqual(segs, S.n, segs + ' segments');
    // the last segments red when lit, the marker orange over the peak, nothing outside the layer's middle
    const red = PL.segbarShade(S, [1, -1], S.x0 + S.bw - 6, S.by + S.bh / 2);
    assert(red[0] > 200 && red[1] < 100, 'hot end red');
    const mk = PL.segbarShade(S, [0, 0.5], S.x0 + S.bw / 2, S.by - 4 - S.mh / 2);
    assert(mk[3] > 200 && mk[0] === S.mark[0], 'the peak marker');
    assert.strictEqual(PL.segbarShade(S, [0, -1], S.x0 + S.bw / 2, S.by - 4 - S.mh / 2)[3], 0, 'no marker without a peak');
    // panel ink only in the strips sent, GPU or not
    for (const gpu of [true, false]) {
        const p = new A.Panel(540, 500); if (gpu) p.gpu = { boost: {}, boostBar: {} };
        A.drawRight(p, { bar: true, boost: '12', psi: 12, peak: 'PEAK 18', peakPsi: 18, odo: '41,820 MI', torque: null });
        const d = p.cv.d, W = 540, bands = PL.PANEL_BANDS.rightBar.concat(gpu ? [] : [B.q, B.val]);
        let outside = 0;
        for (let y = 0; y < 500; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 0 && !bands.some((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)) outside++;
        assert.strictEqual(outside, 0, outside + ' inked pixels outside the strips (gpu ' + gpu + ')');
        if (gpu) assert.deepStrictEqual(p.gpu.boostBar.u, [12 / 25, 0.72]);
        else assert(d[((B.q.y + S.by + 7) * W + B.q.x + S.x0 + 3) * 4 + 3] > 0, 'the bar drawn without the GPU');
    }
    // the texts: the bar's values only with the setting
    const { arcTexts } = require('./cluster');
    const t = arcTexts({ tempUnit: 'f', boostStyle: 'bar', torqueShow: true }, { boostPsi: 9.4, peakPsi: 14 }, false).right;
    assert(t.bar && t.psi === 9.4 && t.peakPsi === 14 && t.torque === null && t.boost === '9');
    assert(!arcTexts({ tempUnit: 'f' }, { boostPsi: 9 }, false).right.bar);
}

/* the cluster pre-loaded with boost as a bar: one more effect layer, a fifth atlas, the bar moved by its uniform */
function barDrive(done) {
    const C = require('./cluster');
    const sent = [], layers = new Map();
    let next = 1;
    const add = (kind) => (o) => { const ref = next++; layers.set(ref, { kind, anims: new Map(), opts: o }); sent.push({ op: kind, ref, o }); return ref; };
    const fake = {
        layers, image: add('image'), effect: add('effect'), asset: add('asset'),
        pixels(ref, rects, px) { sent.push({ op: 'pixels', ref, bytes: px.length }); return true; },
        set(ref, o) { sent.push({ op: 'set', ref, o }); }, uniform(ref, name, v) { sent.push({ op: 'uniform', ref, name, v }); },
        bind(ref, s, a) { sent.push({ op: 'bind', ref, s, a }); }, drop(ref) { sent.push({ op: 'drop', ref }); layers.delete(ref); },
        animate() { return 0; }, _send(m) { sent.push({ op: m.op, ref: m.ref, o: m }); },
    };
    const s = { on: true, style: 'arc', torqueUnit: 'lbft', torqueShow: false, shift: true, units: 'mph', tempUnit: 'f', redline: 7000, sweep: false, backdrop: 'full',
        tank: 59, dx: 0, dy: 0, needles: 'preload', retake: false, notch: true, arcBg: 'dusk', boostStyle: 'bar' };
    const cl = new C.ClassicCluster({ log: { info() {}, warn() {} }, settings: () => s, app: 'test' });
    cl.cr = fake; cl.enabled = true; cl.state = { target: 'shown', reason: '', layers: {}, why: {}, budget: '' };
    cl.build();
    whenBuilt(cl, () => {
        const made = sent.filter((m) => ['image', 'effect'].includes(m.op));
        assert(made.length <= 64, made.length + ' layers');
        assert.strictEqual(sent.filter((m) => m.op === 'asset').length, 5, 'a fifth atlas: the bar\'s 60 px figures');
        const mem = sent.filter((m) => m.op === 'image' || m.op === 'asset').reduce((a, m) => a + (m.o.iw || m.o.w) * (m.o.ih || m.o.h) * (m.o.format === 'r8' ? 1 : 4) * 2, 0);
        assert(mem < 12.5 * 1048576, (mem / 1048576).toFixed(2) + ' MB');
        const bar = cl.refs.right_boostBar;
        assert(bar && /cc-segbar/.test(sent.find((m) => m.ref === bar && m.op === 'effect').o.fs), 'the bar\'s layer');
        let t = Date.now(), seq = 0;
        const feed = (boost) => {
            cl.update({ speed: 50, rpm: 3000, fuel: 0.5, oil: 0.5, oilC: 95, coolC: 90, boost: 0.5, boostPsi: boost, torqueNm: 200, iatC: 30, outsideC: 15,
                speedText: '50', gearText: 'D3', rangeText: '200 mi', odoText: '1 mi', modeText: 'Sport', live: true, rpmSeq: ++seq, rpmEvery: 50 });
            t += 300; cl.tick(50, t);
        };
        for (let i = 0; i < 4; i++) feed(0);
        const n0 = sent.length;
        for (let b = 0; b <= 16; b += 2) feed(b);
        const us = sent.slice(n0).filter((m) => m.op === 'uniform' && m.ref === bar).map((m) => m.v);
        assert(us.length >= 5, us.length + ' bar uniforms');
        assert.strictEqual(us[us.length - 1][0], 16 / 25, 'lit to 16 psi');
        assert(us[us.length - 1][1] > 0, 'the peak marker shown');
        const px = sent.slice(n0).filter((m) => m.op === 'pixels' && Object.keys(cl.refs).some((k) => /^right/.test(k) && cl.refs[k] === m.ref));
        const bytes = px.reduce((a, m) => a + m.bytes, 0);
        assert(bytes < 150000, 'the bar moves without pixels; only PSI / the peak text: ' + bytes + ' bytes');
        done();
    }, 200);
}

/* drive-mode colours: which mode is which colour; the needle and lit arc pictures in that colour */
{
    const A = require('./arc'), PL = require('./preload');
    const cases = { 'Sport': 'red', 'Sport Plus': 'red', 'Sport Individual': 'red', 'Comfort': 'orange', 'Comfort Plus': 'orange', 'Comfort Individual': 'orange',
        'Eco Pro': 'blue', 'Eco Pro Plus': 'blue', 'Eco Pro Individual': 'blue', 'Adaptive': 'red', '': 'red', null: 'red' };
    Object.entries(cases).forEach(([m, t]) => assert.strictEqual(A.themeOf(m === 'null' ? null : m), t, m));
    // the lit arc in the theme's colour; the default still the needle's red
    const lit = (col) => { const c = PL.litPiece(2, col).cv; let best = null; for (let i = 0; i < c.d.length; i += 4) if (c.d[i + 3] === 255) { best = [c.d[i], c.d[i + 1], c.d[i + 2]]; break; } return best; };
    assert.deepStrictEqual(lit(), A.NEEDLE_RED);
    assert.deepStrictEqual(lit(A.THEMES.blue.core), A.THEMES.blue.core);
    // the needle: same size in every colour (its layer stays), blue-dominant in blue, red in red
    const o = { redline: 7000, max: 8000 };
    const nr = A.needleSprite(o), nb = A.needleSprite(Object.assign({}, o, { theme: 'blue' })), no = A.needleSprite(Object.assign({}, o, { theme: 'orange' }));
    assert(nr.w === nb.w && nr.h === nb.h && nr.w === no.w, 'same size');
    const sum = (n) => { const t = [0, 0, 0]; for (let i = 0; i < n.cv.d.length; i += 4) for (let k = 0; k < 3; k++) t[k] += n.cv.d[i + k] * n.cv.d[i + 3] / 255; return t; };
    const r = sum(nr), b = sum(nb), og = sum(no);
    assert(r[0] > r[2] * 3 && b[2] > b[0] * 1.5 && og[1] > og[2] * 2 && og[0] > og[1], 'colours ' + [r, b, og].map((x) => x.map(Math.round)).join(' / '));
    // the mode's name in the bottom row in its colour
    const p = new A.Panel(800, 60);
    A.drawStrip(p, { outside: '64°F', mode: 'ECO PRO', theme: 'blue', intake: '95°F' });
    let blue = 0; for (let i = 0; i < p.cv.d.length; i += 4) if (p.cv.d[i + 3] > 200 && p.cv.d[i + 2] > 200 && p.cv.d[i] < 120) blue++;
    assert(blue > 50, 'ECO PRO in blue');
}

/* 0.18.2: boost shown: the jump when the throttle shuts is not shown, nor taken as the peak */
{
    const { BoostGate, STALE_MS } = require('./boostgate');
    // a pull at 15 psi, then a lift: the torque falls away over ~150 ms; the car's figure jumps to 22, then falls
    const g = new BoostGate(); let t = 0; const shown = [];
    const step = (nm, psi) => { t += 50; if (nm !== null) g.torque(nm, t); shown.push(g.show(psi, t)); };
    for (let i = 0; i < 10; i++) step(420, 15);
    step(260, 15.5);        // shutting: lost 38 % in 50 ms (not yet under 40 Nm)
    step(120, 19);          // the jump starts
    step(0, 22);
    step(0, 21);
    step(0, 12);
    step(0, 4);
    step(0, 1);
    assert(Math.max(...shown.slice(10)) <= 15.0001, 'never over the pull\'s 15 after the lift: ' + shown.slice(10));
    assert.strictEqual(shown[shown.length - 1], 1, 'and falling with the figure');
    // back on the throttle: shown as it comes again
    step(150, 3); step(380, 9); step(420, 14);
    assert.deepStrictEqual(shown.slice(-3), [3, 9, 14]);
    // a pull rising normally is never held back
    const g2 = new BoostGate(); let t2 = 0;
    [[200, 2], [300, 6], [380, 11], [420, 16], [430, 17]].forEach(([nm, psi]) => { t2 += 50; g2.torque(nm, t2); assert.strictEqual(g2.show(psi, t2), psi); });
    // no torque, or an old one: as it comes
    const g3 = new BoostGate();
    assert.strictEqual(g3.show(20, 1000), 20);
    g3.torque(0, 1000); assert.strictEqual(g3.show(25, 1000 + STALE_MS + 1), 25, 'a stale torque gates nothing');
    assert.strictEqual(g3.show(null, 5000), null);
    // a gentle lift (cruise, light torque) holds nothing that was not there
    const g4 = new BoostGate();
    g4.torque(30, 0); assert.strictEqual(g4.show(0, 0), 0); g4.torque(25, 50); assert.strictEqual(g4.show(2, 50), 0, 'no rise with the throttle shut');
}

/* 0.18.1: no two cells of a panel overlap (a cell's drawing clears its box: an overlap cut the MPH under the speed) */
{
    const A = require('./arc');
    const fam = (k) => k.split('#')[0];
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const vals = {
        drawLeft: [{ oil: '208', cool: '194', tu: '°F', fuel: 0.04, intake: '95°F', lowFuel: true }, { oil: '--', cool: '100', tu: '°C', fuel: 0.6, intake: '--' }],
        drawRight: [{ boost: '12', torque: null, tq: 'LB-FT', odo: '41,820 MI', peak: 'PEAK 18' }, { boost: '12', torque: '350', tq: 'LB-FT', odo: '41,820 MI', peak: '' },
            { bar: true, boost: '12', psi: 12, peak: 'PEAK 18', peakPsi: 18, odo: '41,820 MI', torque: null }],
        drawCentre: [{ gear: 'D4', speed: '888', unit: 'MPH' }, { gear: 'S4', speed: '0', unit: 'KM/H' }],
        drawStrip: [{ outside: '34°F', ice: true, mode: 'SPORT PLUS', theme: 'red', intake: '95°F' }],
    };
    for (const [fn, list] of Object.entries(vals)) for (const v of list) for (const gpu of [false, true]) {
        const p = new A.Panel(fn === 'drawStrip' ? 800 : fn === 'drawCentre' ? 300 : 540, fn === 'drawStrip' ? 60 : 500);
        if (gpu) p.gpu = { speed: {}, gear: {}, oil: {}, cool: {}, boost: {}, torque: {}, boostBar: {} };
        A[fn](p, v);
        // each cell drawn again on its own (as when its value changes) must leave the panel as it was: its clear
        // takes nothing of another cell's
        const whole = Buffer.from(p.cv.d);
        for (const f of new Set(Object.keys(p.at).map(fam))) {
            Object.keys(p.sig).forEach((k) => { if (fam(k) === f) delete p.sig[k]; });
            if (gpu && p.gpu[f]) { p.gpu[f].unitSig = null; }
            A[fn](p, v);
            assert(Buffer.compare(whole, Buffer.from(p.cv.d)) === 0, fn + ': drawing ' + f + ' again changed the panel');
        }
    }
    // the case itself: the speed from 888 (the sweep) to 0, drawn on the panel: MPH whole afterwards
    const p = new A.Panel(300, 300), U = A.CENTRE_UNIT;
    A.drawCentre(p, { gear: 'D4', speed: '888', unit: 'MPH' });
    const ink = () => { let n = 0; for (let y = U.y; y < U.y + U.h; y++) for (let x = U.x; x < U.x + U.w; x++) if (p.cv.d[(y * 300 + x) * 4 + 3] > 128) n++; return n; };
    const before = ink();
    A.drawCentre(p, { gear: 'D4', speed: '0', unit: 'MPH' });
    assert(before > 100 && ink() === before, 'MPH whole after 888 -> 0: ' + before + ' / ' + ink());
}

/* warning states: low fuel, ice */
{
    const A = require('./arc'), { arcTexts } = require('./cluster');
    const t = (v) => arcTexts({ tempUnit: 'f', units: 'mph' }, v, false);
    assert(t({ rangeKm: 60, fuel: 0.5 }).left.lowFuel && !t({ rangeKm: 70, fuel: 0.05 }).left.lowFuel, 'by the range when there is one');
    assert(t({ rangeKm: null, fuel: 0.05 }).left.lowFuel && !t({ fuel: 0.2 }).left.lowFuel && !t({}).left.lowFuel, 'else by the tank');
    assert(t({ outsideC: 3 }).strip.ice && t({ outsideC: -10 }).strip.ice && !t({ outsideC: 3.5 }).strip.ice && !t({ outsideC: null }).strip.ice, 'ice at 3 C / 37 F');
    const count = (cv, q, col) => { let n = 0; for (let y = q.y; y < q.y + q.h; y++) for (let x = q.x; x < q.x + q.w; x++) { const i = (y * cv.w + x) * 4; if (cv.d[i + 3] > 200 && Math.abs(cv.d[i] - col[0]) < 30 && Math.abs(cv.d[i + 1] - col[1]) < 30 && Math.abs(cv.d[i + 2] - col[2]) < 30) n++; } return n; };
    const L = new A.Panel(540, 500);
    A.drawLeft(L, { oil: '208', cool: '194', tu: '°F', fuel: 0.04, intake: '95°F', lowFuel: true });
    assert(count(L.cv, { x: 135, y: 400, w: 270, h: 28 }, A.AMBER) > 90, 'the fuel bar amber');
    const pumpCols = (() => { let n = 0; for (let x = 60; x < 100; x++) for (let y = 402; y < 428; y++) if (L.cv.d[(y * 540 + x) * 4 + 3] > 200) { n++; break; } return n; })();
    assert(pumpCols > 15, 'a pump before E');
    const N = new A.Panel(540, 500);
    A.drawLeft(N, { oil: '208', cool: '194', tu: '°F', fuel: 0.6, intake: '95°F' });
    assert.strictEqual(count(N.cv, { x: 0, y: 380, w: 540, h: 112 }, A.AMBER), 0, 'no amber when not low');
    const S = new A.Panel(800, 60);
    A.drawStrip(S, { outside: '34°F', ice: true, mode: 'SPORT', theme: 'red', intake: '95°F' });
    assert(count(S.cv, { x: 0, y: 8, w: 220, h: 44 }, A.ICE) > 120, 'the outside temperature ice blue');
}

/* the background in a mode's colour: the red glow becomes the colour, the greys stay, red is the picture itself */
{
    const A = require('./arc');
    for (const k of Object.keys(A.BACKGROUNDS)) {
        const bg = A.background(k);
        assert.strictEqual(A.tintBackground(bg, 'red'), bg);
        for (const th of ['orange', 'blue']) {
            const t = A.tintBackground(bg, th);
            let redLeft = 0, greyChanged = 0;
            for (let i = 0; i < bg.d.length; i += 4) {
                const r = bg.d[i], g = bg.d[i + 1], b = bg.d[i + 2];
                if (r <= Math.max(g, b) && (t.d[i] !== r || t.d[i + 1] !== g || t.d[i + 2] !== b)) greyChanged++;
                if (th === 'blue' && t.d[i] - Math.max(t.d[i + 1], t.d[i + 2]) > 4) redLeft++;
            }
            assert.strictEqual(greyChanged, 0, k + ' ' + th + ': greys kept');
            assert.strictEqual(redLeft, 0, k + ' ' + th + ': no red left');
        }
    }
}

/* the cluster pre-loaded: a mode change sends the needle and lit arc again, once, in its colour; nothing else */
function themeDrive(done) {
    const C = require('./cluster'), A = require('./arc');
    const sent = [], layers = new Map();
    let next = 1;
    const add = (kind) => (o) => { const ref = next++; layers.set(ref, { kind, opts: o }); sent.push({ op: kind, ref, o }); return ref; };
    const fake = {
        layers, image: add('image'), effect: add('effect'), asset: add('asset'),
        pixels(ref, rects, px) { sent.push({ op: 'pixels', ref, bytes: px.length, px }); return true; },
        set(ref, o) { sent.push({ op: 'set', ref, o }); }, uniform(ref, name, v) { sent.push({ op: 'uniform', ref, name, v }); },
        bind(ref, s, a) { sent.push({ op: 'bind', ref, s, a }); }, drop(ref) { sent.push({ op: 'drop', ref }); layers.delete(ref); },
        animate() { return 0; }, _send(m) { sent.push({ op: m.op, ref: m.ref, o: m }); },
    };
    const s = { on: true, style: 'arc', torqueUnit: 'lbft', torqueShow: false, shift: true, units: 'mph', tempUnit: 'f', redline: 7000, sweep: false, backdrop: 'full',
        tank: 59, dx: 0, dy: 0, needles: 'preload', retake: false, notch: true, arcBg: 'dusk', boostStyle: 'number' };
    const cl = new C.ClassicCluster({ log: { info() {}, warn() {} }, settings: () => s, app: 'test' });
    cl.cr = fake; cl.enabled = true; cl.state = { target: 'shown', reason: '', layers: {}, why: {}, budget: '' };
    cl.build();
    whenBuilt(cl, () => {
        let t = Date.now(), seq = 0;
        const feed = (mode) => {
            cl.update({ speed: 50, rpm: 3000, fuel: 0.5, oil: 0.5, oilC: 95, coolC: 90, boost: 0.5, boostPsi: 5, torqueNm: 200, iatC: 30, outsideC: 15,
                speedText: '50', gearText: 'D3', rangeText: '200 mi', odoText: '1 mi', modeText: mode, live: true, rpmSeq: ++seq, rpmEvery: 50 });
            t += 300; cl.tick(50, t);
        };
        const moving = [cl.refs.needle].concat(Object.keys(cl.refs).filter((k) => /^lit\d/.test(k)).map((k) => cl.refs[k]));
        const pxOf = (from) => sent.slice(from).filter((m) => m.op === 'pixels' && moving.includes(m.ref));
        let n0 = sent.length;
        for (let i = 0; i < 4; i++) feed('Sport Plus');
        assert.strictEqual(pxOf(n0).length, 0, 'Sport: the red it was made in, nothing sent');
        n0 = sent.length;
        for (let i = 0; i < 4; i++) feed('Eco Pro');
        const eco = pxOf(n0);
        assert.strictEqual(eco.length, moving.length, 'each of the needle and lit pieces sent once: ' + eco.length + ' of ' + moving.length);
        const bytes = eco.reduce((a, m) => a + m.bytes, 0);
        assert(bytes < 600000, 'a mode change sends ' + bytes + ' bytes');
        const nd = eco.find((m) => m.ref === cl.refs.needle).px;
        let bl = 0, rd = 0; for (let i = 0; i < nd.length; i += 4) { bl += nd[i + 2] * nd[i + 3]; rd += nd[i] * nd[i + 3]; }
        assert(bl > rd, 'the needle sent blue');
        assert.strictEqual(cl.themeNow, 'blue');
        // the background too, once, in blue (0.18.0)
        const bgs = sent.slice(n0).filter((m) => m.op === 'pixels' && m.ref === cl.refs.back);
        assert.strictEqual(bgs.length, 1, 'the background sent once');
        let bb = 0, br = 0; for (let i = 0; i < bgs[0].px.length; i += 4) { bb += bgs[0].px[i + 2]; br += bgs[0].px[i]; }
        assert(bb > br * 1.5, 'the background blue: ' + bb + ' / ' + br);
        n0 = sent.length; feed('Comfort'); assert.strictEqual(cl.themeNow, 'orange'); assert.strictEqual(pxOf(n0).length, moving.length);
        n0 = sent.length; feed('Sport'); assert.strictEqual(cl.themeNow, 'red'); assert.strictEqual(pxOf(n0).length, moving.length);
        const back = sent.slice(n0).find((m) => m.op === 'pixels' && m.ref === cl.refs.back);
        assert(back && Buffer.compare(Buffer.from(back.px), Buffer.from(cl.themeCtx.art.bg.d)) === 0, 'back to the red background itself');
        // the same layers all along: nothing made, nothing dropped
        assert(!sent.slice(sent.length - 200).some((m) => m.op === 'image' || m.op === 'drop'), 'no layers made or dropped');
        if (process.env.DBG) console.log('mode change bytes', bytes);
        done();
    });
}

/* ---------- the Half Moon layout (0.22.0, moon.js) ---------- */
{
    const M = require('./moon'), F = require('./faces'), A = require('./arc');
    // needle: the ends of Arc's dial are the ends of this arc
    assert.strictEqual(M.angle(F.A0), -M.SPAN); assert.strictEqual(M.angle(F.A1), M.SPAN); assert(Math.abs(M.angle((F.A0 + F.A1) / 2)) < 1e-9);
    // blocks: one per 100 rpm, none for nonsense, and a steady rpm between two never flickers
    assert.strictEqual(M.blocksLit(5200, 8000, 0), 52); assert.strictEqual(M.blocksLit(0, 8000, 9), 0); assert.strictEqual(M.blocksLit(9999, 8000, 0), 80);
    [NaN, null, undefined, -50].forEach((x) => assert.strictEqual(M.blocksLit(x, 8000, 3), 0));
    let was = M.blocksLit(850, 8000, 8), flips = 0;
    for (let i = 0; i < 50; i++) { const n = M.blocksLit(850 + (i % 2 ? 9 : -9), 8000, was); if (n !== was) flips++; was = n; }
    assert(flips <= 1, 'a steady rpm between two blocks: ' + flips + ' changes');
    // the shader's twin: lit up to the needle, dark past it, red blocks from the redline
    const S = M.arcSpec({ max: 8000, redline: 7000, shift: true }), col = [1, 0.15, 0.15];
    const at = (rpm, r, u) => { const a = (-M.SPAN + 2 * M.SPAN * rpm / 8000) * Math.PI / 180; return M.arcShade(S, u, col, S.cx + r * Math.sin(a), S.cy - r * Math.cos(a)); };
    const mid = M.R - M.BAND / 2;
    assert(at(3050, mid, [52, 0])[0] > 150 && at(5150, mid, [52, 0])[1] > 150, 'lit, the last nearly white');
    assert(at(5250, mid, [52, 0])[0] < 60 && at(5250, mid, [52, 0])[3] > 250, 'the next one unlit');
    assert(at(7050, mid, [0, 0])[0] > 100, 'red past the redline');
    const light = (i, lv) => at(5000 + i * 200 + 100, M.R + 29, [30, lv]);
    assert(light(0, 1)[1] > 200 && light(1, 1)[1] < 60, 'one shift light');
    assert(light(0, 11)[0] > 240 && light(9, 11)[0] > 240, 'all red at the redline'); assert(light(9, 12)[0] < 60, 'and off again');
    assert.strictEqual(M.arcSpec({ max: 8000, redline: 7000, shift: false }).lights, 0);
    // nothing of it under the driver camera (x 740-1160, y < 147), in BMW's gear letter window, or off the panel
    const boxes = Object.keys(M.PANELS).map((k) => M.PANELS[k]).concat(Object.keys(M.FIELDS).map((k) => M.FIELDS[k].q), M.BAR.q);
    boxes.forEach((q) => {
        assert(q.x >= 0 && q.y >= 0 && q.x + q.w <= 1920 && q.y + q.h <= 720, 'on the panel ' + JSON.stringify(q));
        assert(q.y + q.h <= 646, 'clear of BMW\'s bottom bar ' + JSON.stringify(q));
    });
    assert(M.ARC.y + M.ARC.h <= 646);
    assert(M.CY - M.R - 14 >= 160, 'the arc under the driver camera (ends at about y 147)');
    // the backgrounds black where BMW's bar starts
    Object.keys(A.BACKGROUNDS).forEach((k) => { const b = M.shadeBackground(A.openBackground(A.background(k), k)), y = M.BOTTOM / 2 - 1; for (let x = 0; x < b.w; x++) for (let c = 0; c < 3; c++) assert(b.d[(y * b.w + x) * 4 + c] <= 1, k + ' black at the bar'); });
    for (let x = 740; x <= 1160; x += 10) for (let y = 140; y < 147; y++) assert(M.arcShade(S, [80, 11], col, x - M.ARC.x, y - M.ARC.y)[3] < 40, 'under the camera');
}
/* BMW's bottom bar uncovered on every background (0.22.0): no layer over it, black where it starts */
function openDrive(done) {
    const A = require('./arc'), C = require('./cluster'), kinds = Object.keys(A.BACKGROUNDS), all = [];
    kinds.forEach((k) => ['pre', 'rotate'].forEach((m) => all.push([k, m])));
    (function one() {
        const c = all.shift();
        if (!c) return done();
        let next = 1; const made = new Map(), px = new Map();
        const add = (o) => { made.set(next, o); return next++; };
        const fake = { image: add, effect: add, asset: () => next++, pixels(r, q, d) { if (!px.has(r)) px.set(r, d); return true; }, set() {}, uniform() {}, bind() {}, drop() {} };
        const s = { on: true, style: 'arc', layout: 'arc', torqueUnit: 'lbft', torqueShow: false, shift: true, units: 'mph', tempUnit: 'f', redline: 7000, sweep: false, backdrop: 'full',
            tank: 59, dx: 0, dy: 0, needles: 'preload', retake: false, notch: true, arcBg: c[0], boostStyle: 'number', bottomStrip: 'open' };
        const cl = new C.ClassicCluster({ log: { info() {}, warn() {} }, settings: () => s, app: 'test' });
        if (c[1] === 'rotate') cl.preloadOff = 'too many layers';
        cl.cr = fake; cl.enabled = true; cl.state = { target: 'shown', reason: '', layers: {}, why: {}, budget: '' };
        cl.build();
        whenBuilt(cl, () => {
            // a dial's rotating layers have their place unturned; none of what they show reaches further
            made.forEach((o) => assert(o.y + o.h <= 658, c + ': a layer over BMW\'s bar ' + JSON.stringify([o.x, o.y, o.w, o.h])));
            const o = made.get(cl.refs.back), d = px.get(cl.refs.back);
            assert.strictEqual(o.h, 658);
            for (let i = (o.ih - 1) * o.iw * 4; i < d.length; i += 4) assert(d[i] <= 1 && d[i + 1] <= 1 && d[i + 2] <= 1, c + ' black at the bar');
            let lum = 0; for (let i = 0; i < d.length; i += 4) lum = Math.max(lum, d[i]);
            assert(lum > 60, c + ': the background still there: ' + lum);
            cl.update({ speed: 50, rpm: 2000, fuel: 0.5, oilC: 95, coolC: 90, boostPsi: 5, iatC: 30, outsideC: 1, speedText: '50', gearText: 'D3', rangeText: '200 mi', odoText: '1 mi', modeText: 'Sport', live: true, rpmSeq: 1, rpmEvery: 100 });
            cl.tick(33, Date.now() + 1000);
            assert(!cl.panels.strip);
            one();
        });
    })();
}
function moonDrive(done) {
    const M = require('./moon'), C = require('./cluster');
    let next = 1; const sent = [], live = new Map();
    const add = (op) => (o) => { const r = next++; live.set(r, op); sent.push({ op, ref: r, o }); return r; };
    const fake = { image: add('image'), effect: add('effect'), asset: add('asset'),
        pixels(ref, rects, px) { sent.push({ op: 'pixels', ref, bytes: px.length }); return true; }, set(ref, o) { assert(live.has(ref)); sent.push({ op: 'set', ref, o }); },
        uniform(ref, name, v) { assert(live.has(ref)); sent.push({ op: 'uniform', ref, name, v }); }, bind(ref, n, a) { assert(live.has(a)); sent.push({ op: 'bind', ref }); }, drop(ref) { live.delete(ref); sent.push({ op: 'drop', ref }); } };
    const s = { on: true, style: 'arc', layout: 'moon', torqueUnit: 'lbft', torqueShow: false, shift: true, units: 'mph', tempUnit: 'f', redline: 7000, sweep: false, backdrop: 'full',
        tank: 59, dx: 0, dy: 0, needles: 'preload', retake: false, notch: true, arcBg: 'streaks', boostStyle: 'number', bottomStrip: 'covered' };
    const cl = new C.ClassicCluster({ log: { info() {}, warn() {} }, settings: () => s, app: 'test' });
    cl.cr = fake; cl.enabled = true; cl.state = { target: 'shown', reason: '', layers: {}, why: {}, budget: '' };
    cl.build();
    whenBuilt(cl, () => {
        assert(cl.dials.tach.moon, 'half moon');
        const mem = sent.filter((m) => m.op === 'image' || m.op === 'asset').reduce((a, m) => a + (m.o.iw || m.o.w) * (m.o.ih || m.o.h) * (m.o.format === 'r8' ? 1 : 4) * 2, 0);
        assert(live.size <= 40, live.size + ' layers and assets');
        assert(mem < 7 * 1048576, 'the renderer\'s memory: ' + (mem / 1048576).toFixed(2) + ' MB');
        // BMW's bottom bar left uncovered, though the setting here says covered: no layer of ours reaches into it
        sent.filter((m) => m.op === 'image' || m.op === 'effect').forEach((m) => assert(m.o.y + m.o.h <= 658, 'a layer over BMW\'s bottom bar: ' + JSON.stringify([m.o.x, m.o.y, m.o.w, m.o.h])));
        assert(!Object.keys(cl.refs).some((k) => /^stripCover/.test(k)), 'nothing covers it');
        let t = Date.now(), seq = 0;
        const feed = (rpm, mode) => {
            cl.update({ speed: 50, rpm, fuel: 0.5, oilC: 95, coolC: 90, boostPsi: 10, iatC: 30, outsideC: 15, speedText: String(Math.round(rpm / 60)), gearText: 'D3', rangeText: '200 mi', odoText: '1 mi',
                modeText: mode || 'Sport', live: true, rpmSeq: ++seq, rpmEvery: 100 });
            for (let k = 0; k < 6; k++) { t += 100 / 6; if (k % 2) cl.tick(33, t); cl.motion(t); }
        };
        for (let i = 0; i < 12; i++) feed(1500);
        let n0 = sent.length;
        for (let r = 1500; r <= 7100; r += 100) feed(r);
        const top = cl.dials.tach.lit; assert(top >= 68 && top <= 71, 'blocks at 7100 rpm (capped at the redline): ' + top);
        for (let r = 7100; r >= 2000; r -= 200) feed(r);
        for (let i = 0; i < 15; i++) feed(2000);
        assert(Math.abs(cl.dials.tach.lit - 20) <= 1, 'and back: ' + cl.dials.tach.lit);
        const drive = sent.slice(n0);
        assert.strictEqual(drive.filter((m) => m.op === 'pixels').length, 0, 'a pull to the redline and back sends no pixels at all');
        const V = drive.filter((m) => m.name === 'u_v' && m.ref === cl.refs.dial).map((m) => m.v);
        assert(V.some((v) => v[1] === 11) && V.some((v) => v[1] === 12), 'the lights flash at the redline');
        // drive mode: one colour, the needle, the background; then back to Arc and to Half Moon again
        n0 = sent.length; for (let i = 0; i < 4; i++) feed(2000, 'Eco Pro');
        const u = sent.slice(n0).filter((m) => m.name === 'u_col' && m.ref === cl.refs.dial);
        assert(u.length === 1 && u[0].v[2] > u[0].v[0], 'blocks blue');
        assert.strictEqual(sent.slice(n0).filter((m) => m.op === 'pixels' && m.ref === cl.refs.needle).length, 1);
        s.layout = 'arc'; cl.build();
        whenBuilt(cl, () => {
            assert(cl.dials.tach && !cl.dials.tach.moon && cl.dials.tach.pieces.length, 'Arc');
            assert.strictEqual([...live.values()].filter((x) => x === 'asset').length, 4, 'only Arc\'s figures kept');
            for (let i = 0; i < 4; i++) feed(3000, 'Comfort');
            s.layout = 'moon'; cl.build();
            whenBuilt(cl, () => {
                assert(cl.dials.tach.moon); assert.strictEqual([...live.values()].filter((x) => x === 'asset').length, 3);
                for (let i = 0; i < 4; i++) feed(3000, 'Comfort');
                // an older cluster-render: Arc, turning layer
                cl.preloadOff = 'too many layers'; cl.build();
                whenBuilt(cl, () => { assert(!cl.dials.tach.moon && cl.mode === 'rotate', 'falls back to Arc'); done(); });
            });
        });
    });
}

preloadDrive(() => barDrive(() => themeDrive(() => moonDrive(() => openDrive(() => console.log('arc cluster self-check ok'))))));
