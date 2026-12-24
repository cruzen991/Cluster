'use strict';
/* link.js and the page against the video program itself, as `make program` builds it for a computer (native/turncamera-video).
 * Not built: nothing to test here, and it says so. */
const assert = require('assert');
const cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const R = require('../../tools/kitpath');
const A = path.join(R, 'apps', 'mx_turncamera');
const { createLink } = require(path.join(A, 'link'));
const P = require(path.join(A, 'pages')), cfg = require(path.join(A, 'config'));

const PROGRAM = path.join(R, 'native', 'turncamera-video', 'build', 'turncamera-video-host');
const quiet = { info() {}, warn() {}, error() {} };
const guard = (n, fn) => function () { return fn.apply(this, arguments); };
const until = (f, ms) => new Promise((res, rej) => {
    const end = Date.now() + ms, t = setInterval(() => {
        if (f()) { clearInterval(t); res(); } else if (Date.now() > end) { clearInterval(t); rej(new Error('not within ' + ms + ' ms: ' + f)); }
    }, 20);
});

module.exports = !fs.existsSync(PROGRAM) ? (console.log('(the video program is not built: not tested together)'), []) : [
    ['the app and the program understand each other', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turncam-'));
        const at = (f) => path.join(dir, f);
        const child = cp.spawn(PROGRAM, ['--socket', at('app.sock'), '--render', at('none.sock'), '--stream', 'cameras', '--samples', dir],
            { env: Object.assign({}, process.env, { FAKE_AVB: at('bus.sock') }), stdio: 'ignore' });
        const ended = new Promise((res) => child.on('exit', (code) => res(code)));
        const l = createLink({ cfg: Object.assign({}, cfg, { socket: at('app.sock'), retryMs: 50 }), log: quiet, guard, app: 'mx_turncamera' });
        const left = { camera: 'left', box: { x: 0, y: 0, w: cfg.map.w, h: cfg.map.h }, zoom: 130, across: 10, down: 40, mirror: true };
        let show = null;
        const run = setInterval(() => l.tick(show, Date.now()), 50);
        try {
            await until(() => l.state(), 5000);
            assert.ok(l.version());
            const s = l.state();
            // every field the page reads is there, and of the kind it takes it for
            assert.deepStrictEqual([typeof s.shown, typeof s.fps, typeof s.size, s.map, s.fault], ['boolean', 'number', 'string', 'hidden', undefined]);
            show = left;                                   // nothing to show it on: it says so, in a word the page knows
            await until(() => l.state() && l.state().fault, 6000);
            assert.strictEqual(l.state().fault, 'renderer');
            assert.ok(l.state().error.length > 3);
            const lines = P.works({ now: { side: 'left' }, cam: { phase: 'on' }, turnSeen: true, program: true, state: l.state(), cfg });
            assert.ok(lines.some((r) => r[2] === 'bad'));
            assert.ok(!lines.some((r) => /renderer|undefined|null/.test(r[1])), JSON.stringify(lines));
        } finally {
            clearInterval(run);
            l.close();
            child.kill('SIGTERM');
        }
        assert.strictEqual(await ended, 0);
    }],
    ['asked by hand, as its README says', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turncam-'));
        const at = (f) => path.join(dir, f);
        const ask = (line, secs) => new Promise((res) => cp.execFile(PROGRAM, ['--socket', at('app.sock'), 'ask', line, String(secs)], (e, out, err) => res({ code: e ? e.code : 0, out, err })));
        const hello = '{"op":"hello","v":1,"app":"hand"}';
        const none = await ask(hello, 1);
        assert.strictEqual(none.code, 1);
        assert.strictEqual(none.err.indexOf(at('app.sock') + ': '), 0, none.err);          // which place it looked at, and why not
        const child = cp.spawn(PROGRAM, ['--socket', at('app.sock'), '--render', at('none.sock'), '--stream', 'cameras', '--samples', dir],
            { env: Object.assign({}, process.env, { FAKE_AVB: at('bus.sock') }), stdio: 'ignore' });
        const ended = new Promise((res) => child.on('exit', (code) => res(code)));
        const states = (r) => r.out.trim().split('\n').map((l) => JSON.parse(l)).map((s) => { assert.strictEqual(s.v, 1); return s.state; });
        try {
            await until(() => fs.existsSync(at('app.sock')), 5000);
            const said = await ask(hello, 1);
            assert.strictEqual(said.code, 0);
            assert.ok(states(said).length >= 1 && states(said).every((s) => s.map === 'hidden' && s.packets === 0));
            const taken = states(await ask('{"op":"sample","secs":1}', 3));
            assert.ok(taken.some((s) => s.sample === 'being written: ' + at('stream.h264')));
            assert.strictEqual(taken.pop().sample, at('stream.h264') + ': 0 pictures, 0 bytes');
            assert.ok(fs.existsSync(at('stream.h264')));
        } finally {
            child.kill('SIGTERM');
        }
        assert.strictEqual(await ended, 0);
    }],
];
