'use strict';
/* The page on both surfaces the car uses: the GPU renderer's recorder and the software canvas. */
const assert = require('assert');
const fs = require('fs'), path = require('path');
const R = require('../../tools/kitpath');
const { Recorder, play } = require(path.join(R, 'kit', 'runtime', 'record'));
const { Canvas } = require(path.join(R, 'kit', 'runtime', 'canvas'));
const fonts = require(path.join(R, 'kit', 'runtime', 'fonts'));
const A = path.join(R, 'apps', 'mx_turncamera');
const P = require(path.join(A, 'pages')), cfg = require(path.join(A, 'config'));

const theme = { accent: '#4d9fff', text: '#ffffff' };
function model(x) {
    return Object.assign({ act: new Proxy({}, { get: () => () => {} }), cfg, now: { side: null, why: 'idle', test: false }, turn: null, turnSeen: true, speed: 0, stage: 'P', active: true, program: true,
        cam: { phase: 'ready' }, state: { map: 'hidden' }, view: { zoom: 100, across: 0, down: 50 }, mirror: false, own: false }, x);
}
const models = () => {
    const there = { shown: true, size: '1280x480', fps: 30, map: 'shown' };
    const out = Object.keys(P.TEXTS.cam).map((phase) => model({ cam: { phase, tookMs: 12345 }, now: { side: 'left', why: 'turn', test: false } }));
    ['left', 'right', 'both', null].forEach((turn) => out.push(model({ turn, turnSeen: false })));
    ['left', 'right'].forEach((side) => [[100, 0, 50], [130, 10, 40], [250, 100, 100], [250, 0, 0], [170, 50, 70]].forEach((v) => [true, false].forEach((mirror) =>
        out.push(model({ now: { side, why: 'test', test: true }, state: there, view: { zoom: v[0], across: v[1], down: v[2] }, mirror })))));
    out.push(model({ active: false, program: false, state: null, cam: {}, speed: undefined, stage: undefined }));
    out.push(model({ active: false, own: true }));
    out.push(model({ speed: 255, stage: 'D', now: { side: 'right', why: 'turn', test: false }, state: { shown: true, size: '1280x480', fps: 29.97, map: 'shown' } }));
    Object.keys(P.TEXTS.fault).forEach((fault) => out.push(model({ state: { map: 'hidden', fault, error: 'the program\'s own words' } })));
    Object.keys(P.TEXTS.seen).forEach((camera) => out.push(model({ now: { side: 'left', why: 'turn', test: false }, state: { shown: false, packets: 5, camera, map: 'waiting' } })));
    out.push(model({ now: { side: 'left', why: 'turn', test: false }, state: { shown: false, packets: 0, camera: 'none' } }));
    out.push(model({ state: { map: 'blocked' } }));
    return out;
};

module.exports = [
    ['every state of the page draws on the GPU recorder and on the canvas', () => {
        models().forEach((m, i) => {
            const r = new Recorder(1600, 520);
            P.draw(r, theme, m);
            assert.ok(r.n > 100 && r.n < 30000, 'state ' + i + ': ' + r.n + ' words');
            play(r.words(), new Canvas(1600, 520));
            P.draw(new Canvas(1600, 520), theme, m);
        });
    }],
    ['the buttons: in reading order, large enough, on the screen, none over another', () => {
        const r = new Recorder(1600, 520);
        P.draw(r, theme, model({ view: { zoom: 150, across: 10, down: 40 } }));
        assert.deepStrictEqual(r.targets.map((t) => t.key), ['test:left', 'test:right', 'reset', 'zoom-', 'zoom+', 'across-', 'across+', 'down-', 'down+']);
        r.targets.forEach((a, i) => {
            assert.ok(a.w >= 72 && a.h >= 44, a.key + ' ' + a.w + 'x' + a.h);
            assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= 1600 && a.y + a.h <= 520, a.key);
            r.targets.slice(i + 1).forEach((b) => assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, a.key + ' over ' + b.key));
        });
    }],
    ['no test while driving or in R; nothing to move up and down without a zoom; nothing to put back at the start', () => {
        const keys = (x) => { const r = new Recorder(1600, 520); P.draw(r, theme, model(x)); return r.targets.map((t) => t.key).join(' '); };
        assert.ok(!/test/.test(keys({ speed: 30, stage: 'D' })));
        assert.ok(!/test/.test(keys({ stage: 'R' })));
        assert.ok(/test:left/.test(keys({ speed: undefined, stage: undefined })));
        assert.ok(!/test/.test(keys({ program: false })), 'no video program: nothing to test');
        assert.ok(!/down/.test(keys({})));
        assert.ok(!/reset/.test(keys({})));
    }],
    ['the drawn cluster has the picture only once it is on the real one', () => {
        const left = { side: 'left', why: 'turn', test: false }, there = { shown: true, size: '1280x480', fps: 30, map: 'shown' };
        const drawn = (x) => {
            const cv = new Canvas(1600, 520);
            P.draw(cv, theme, model(x));
            let s = '';                              // the middle of the cluster's map
            for (let y = 190; y < 350; y += 5) for (let px = 340; px < 580; px += 5) s += cv.d.slice((y * 1600 + px) * 4, (y * 1600 + px) * 4 + 3).join() + ';';
            return s;
        };
        const map = drawn({}), picture = drawn({ now: left, state: there });
        assert.notStrictEqual(picture, map);
        [{ shown: false, map: 'hidden' }, { shown: false, map: 'waiting' }, { shown: false, map: 'blocked' }, null].forEach((state) =>
            assert.strictEqual(drawn({ now: left, state }), map, JSON.stringify(state)));
        assert.strictEqual(drawn({ now: left, state: there, program: false }), map, 'the program gone, its last word still here');
        assert.strictEqual(drawn({ state: there }), map, 'the signal is off');
        const other = drawn({ now: { side: 'right', why: 'turn', test: false }, state: there });
        assert.ok(other !== map && other !== picture);
        assert.notStrictEqual(drawn({ now: left, state: there, mirror: true }), picture);
        assert.notStrictEqual(drawn({ now: left, state: there, view: { zoom: 150, across: 20, down: 50 } }), picture);
    }],
    ['what comes from behind is at the rear end: at the left on the left camera, at the right on the right one; turned over, as a mirror has it', () => {
        const S = require(path.join(A, 'shot')), W = 1088, H = 480;
        const red = (side, mirror) => {                // the middle of the red car, which is drawn behind ours
            const cv = new Canvas(W, H).clear('#000000');
            S.shot(cv, { x: 0, y: 0, w: W, h: H }, { side, mirror, cut: { zoom: 100, across: 0, down: 50 } });
            let n = 0, sum = 0;
            for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) { const i = (y * W + x) * 4; if (cv.d[i] > 110 && cv.d[i + 1] < 70 && cv.d[i + 2] < 80) { n++; sum += x; } }
            assert.ok(n > 50, side + ': ' + n);
            return sum / n / W;
        };
        const l = red('left', false), r = red('right', false);
        assert.ok(l < 0.45 && r > 0.55, l + ' ' + r);
        assert.ok(red('left', true) > 0.55 && red('right', true) < 0.45);
    }],
    ['the drawn picture takes all of the map\'s place, both fading toward the sides, where the numbers are', () => {
        const left = { side: 'left', why: 'turn', test: false }, there = { shown: true, size: '1280x480', fps: 30, map: 'shown' };
        const page = (x) => { const cv = new Canvas(1600, 520); P.draw(cv, theme, model(x)); return cv.d; };
        const light = (d, x, y) => d[(y * 1600 + x) * 4] + d[(y * 1600 + x) * 4 + 1] + d[(y * 1600 + x) * 4 + 2];
        const map = page({ speed: undefined }), picture = page({ speed: undefined, now: left, state: there });
        // between the numbers, in rows without a line: the sky, the road; black above and below, and at the gauges' faces
        [262, 685].forEach((x) => [map, picture].forEach((d, i) => assert.ok(light(d, x, 160) < 90, ['map', 'picture'][i] + ' at ' + x + ': ' + light(d, x, 160))));
        for (let x = 345; x < 600; x++) {
            [160, 300].forEach((y) => [map, picture].forEach((d, i) => assert.ok(light(d, x, y) > 40, ['map', 'picture'][i] + ' at ' + x + ',' + y + ': ' + light(d, x, y))));
            [122, 360].forEach((y) => [map, picture].forEach((d, i) => assert.ok(light(d, x, y) < 60, ['map', 'picture'][i] + ' at ' + x + ',' + y + ': ' + light(d, x, y))));
        }
        const sky = (x) => light(picture, x, 160);
        assert.ok(sky(280) < sky(460) * 0.9 && sky(650) < sky(460) * 0.9, [sky(280), sky(460), sky(650)].join());
        // the frame on the page is the part that is shown: the whole height, and as wide as the map is
        const S = require(path.join(A, 'shot')), f = S.frameOf({ zoom: 100, across: 0, down: 50 }, cfg.map.w / cfg.map.h);
        assert.deepStrictEqual([f.x, f.y, f.h, Math.round(f.w * 1280)], [0, 0, 1, 1088]);
    }],
    ['what is drawn of a side picture stays inside its box', () => {
        const S = require(path.join(A, 'shot')), W = 400, H = 200, b = { x: 103.4, y: 41.7, w: 151.2, h: 110.4 };
        ['left', 'right'].forEach((side) => [undefined, { zoom: 100, across: 0, down: 50 }, { zoom: 250, across: 37, down: 62 }, { zoom: 180, across: 100, down: 0 }].forEach((cut) => {
            const cv = new Canvas(W, H).clear('#ff00ff');
            S.shot(cv, b, { side, mirror: true, cut });
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const i = (y * W + x) * 4, bare = cv.d[i] === 255 && cv.d[i + 1] === 0 && cv.d[i + 2] === 255;
                    if (x < b.x - 2 || x > b.x + b.w + 1 || y < b.y - 2 || y > b.y + b.h + 1) assert.ok(bare, side + ' ' + JSON.stringify(cut) + ': drawn at ' + x + ',' + y);
                    if (x > b.x + 1 && x < b.x + b.w - 2 && y > b.y + 1 && y < b.y + b.h - 2) assert.ok(!bare, side + ' ' + JSON.stringify(cut) + ': a hole at ' + x + ',' + y);
                }
            }
        }));
    }],
    ['every letter is in the font, every text inside the screen', () => {
        const cv = new Canvas(1600, 520), real = cv.text.bind(cv), seen = new Map();
        cv.own = true;
        cv.text = (s, x, y, size, c, o) => {
            const w = cv.textWidth(String(s), size, o), a = (o && o.align) || 'left', l = a === 'center' ? x - w / 2 : a === 'right' ? x - w : x;
            assert.ok(l >= 0 && l + w <= 1600, s + ' at ' + Math.round(l));
            seen.set(String(s) + '|' + ((o && o.font) || 'label') + '|' + size, 1);
            return real(s, x, y, size, c, o);
        };
        models().forEach((m) => P.draw(cv, theme, m));
        Array.from(seen.keys()).forEach((k) => {
            const q = k.split('|'), f = fonts.get(q[1], Number(q[2]), q[0]);
            Array.from(q[0]).forEach((ch) => assert.ok(ch === ' ' || f.glyphs[ch.codePointAt(0)], JSON.stringify(ch) + ' of "' + q[0] + '" is not in ' + q[1]));
        });
    }],
    ['what works, in words: each line has its reason', () => {
        const line = (m, i) => P.works(m)[i].join(' | ');
        assert.strictEqual(line(model({ turn: 'left' }), 0), 'Turn signal | left | ok');
        assert.strictEqual(line(model({ turnSeen: false }), 0), 'Turn signal | nothing from the car yet | dim');
        assert.strictEqual(line(model({ cam: { phase: 'on', tookMs: 640 } }), 1), 'Camera | on (after 0.6 s) | ok');
        assert.strictEqual(line(model({ cam: { phase: 'parking' } }), 1), 'Camera | busy: BMW\'s parking view | warn');
        assert.strictEqual(line(model({ program: false }), 2), 'Picture | no video program in the car | bad');
        assert.strictEqual(line(model({ program: false, cam: { phase: 'idle' } }), 1), 'Camera | waiting for the video program | dim');
        assert.strictEqual(line(model({ program: false, cam: { phase: 'none' } }), 1), 'Camera | no camera service in the car | bad');
        const left = (state) => model({ now: { side: 'left' }, state });
        assert.strictEqual(line(left({ shown: false, packets: 0, camera: 'none' }), 2), 'Picture | nothing from the cameras yet | warn');
        assert.strictEqual(line(left({ shown: false, packets: 90, camera: 'rear' }), 2), 'Picture | still the picture of the rear camera | warn');
        assert.strictEqual(line(left({ shown: false, packets: 90, camera: 'left' }), 2), 'Picture | waiting for a whole picture | warn');
        assert.strictEqual(line(left({ shown: true, packets: 90, camera: 'left', size: '1280x480', fps: 29.8 }), 2), 'Picture | 1280 × 480, 30 fps | ok');
        assert.strictEqual(line(model({ state: { map: 'blocked' } }), 3), 'Cluster | set the middle of the cluster to the map | warn');
        assert.strictEqual(line(model({ stage: 'D' }), 3), 'Cluster | waiting for the turn signal | dim');
        ['P', 'N', 'R'].forEach((stage) => assert.strictEqual(line(model({ stage }), 3), 'Cluster | shows only in D | dim'));
        assert.strictEqual(line(model({ stage: undefined }), 3), 'Cluster | no gear from the car yet | dim');
        assert.strictEqual(line(left({ shown: false, map: 'hidden' }), 3), 'Cluster | waiting for the picture | warn');
        assert.strictEqual(line(left({ shown: true, map: 'shown' }), 3), 'Cluster | showing the picture | ok');
    }],
    ['what the video program says is wrong: in its line, in Polish, and only there', () => {
        const at = (fault) => P.works(model({ state: { map: 'hidden', fault, error: 'create_receiver: NULL' } })).map((l) => l.join(' | '));
        assert.strictEqual(at('stream')[2], 'Picture | no way to the cameras\' network | bad');
        assert.strictEqual(at('renderer')[3], 'Cluster | the cluster service does not answer | bad');
        assert.strictEqual(at('renderer')[2], 'Picture | ready | ok');
        assert.deepStrictEqual(at('something new'), at(undefined));
        // each word the program can say has its words here (native/turncamera-video/car)
        const src = ['screen.cpp', 'program.cpp'].map((f) => fs.readFileSync(path.join(R, 'native', 'turncamera-video', 'car', f), 'utf8')).join('\n');
        const said = [];
        src.replace(/::fault\(std::string \*why\) const\n\{[\s\S]*?\n\}/g, (body) => body.replace(/return "(\w+)"/g, (x, w) => said.push(w)));
        assert.deepStrictEqual(said.sort(), Object.keys(P.TEXTS.fault).sort());
    }],
];
