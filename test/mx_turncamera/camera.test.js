'use strict';
/* camera.js against a made-up camera unit with its own clock: what is asked, when, and what is left alone. */
const assert = require('assert');
const path = require('path');
const R = require('../../tools/kitpath');
const A = path.join(R, 'apps', 'mx_turncamera');
const { createCamera, stateOf } = require(path.join(A, 'camera'));
const cfg = require(path.join(A, 'config'));

const quiet = { info() {}, warn() {}, error() {} };
const OFF = { application: 0, mode: 0, perspective: 0 };

/**
 * The unit: one state, seen over both services. works: which way it obeys; startMs: 255 for this long after a client
 * attached; switchMs: from an ask to the new view; notify: tells of a change by itself, or only when read.
 */
function unit(opts) {
    const o = Object.assign({ works: { icam: true, xview: true }, there: { icam: true, xview: true }, startMs: 0, switchMs: 400, notify: true, state: OFF }, opts);
    const u = { now: 0, state: o.state, calls: [], clients: [], deaf: [], due: [], next: 100, opts: o, cam: null, silent: false };
    const tell = () => { if (u.cam && !u.silent) ['icam', 'xview'].forEach((w) => { if (o.there[w]) u.cam.state(w, { state: u.state }); }); };
    u.set = (s) => { u.state = s; if (o.notify) tell(); };
    const later = (ms, f) => u.due.push([u.now + ms, f]);
    const asked = (way, st) => {
        u.calls.push([way, st.app, st.view, u.now]);
        if (!o.works[way]) return;
        if (u.state.application === 255) return;            // still starting: dropped
        later(o.switchMs, () => u.set({ application: st.app, mode: st.mode, perspective: st.view }));
    };
    u.svc = {
        icam: {
            ready: () => o.there.icam,
            attach() { const c = u.next++; u.clients.push(c); u.calls.push(['attach', c]);
                if (o.startMs) { const was = u.state; u.set({ application: 255, mode: 255, perspective: 255 }); later(o.startMs, () => u.set(was)); }
                return Promise.resolve(c); },
            detach(c) { u.calls.push(['detach', c]); u.clients = u.clients.filter((x) => x !== c); return Promise.resolve(); },
            ask(c, st) { if (u.clients.indexOf(c) < 0) throw new Error('not a client: ' + c); if (u.deaf.indexOf(c) < 0) asked('icam', st); else u.calls.push(['unheard', c]); return Promise.resolve(); },
        },
        xview: { ready: () => o.there.xview, ask(st) { asked('xview', st); return Promise.resolve(); } },
        read: () => tell(),
    };
    return u;
}
const flush = () => new Promise((res) => setImmediate(res));
function start(opts, memo) {
    const u = unit(opts), memos = [];
    const cam = createCamera({ svc: u.svc, cfg, log: quiet, memo, onMemo: (m) => memos.push(JSON.parse(JSON.stringify(m))) });
    u.cam = cam;
    u.memo = () => memos[memos.length - 1];
    if (!(opts && opts.mute)) u.svc.read();
    u.run = async (want, ms) => {
        for (let t = 0; t < ms; t += 200) {
            u.now += 200;
            u.due = u.due.filter((d) => { if (d[0] > u.now) return true; d[1](); return false; });
            cam.tick(Object.assign({ ready: true, side: null, always: false }, want), u.now);
            await flush();
        }
        return cam.status();
    };
    u.asks = (way) => u.calls.filter((c) => (way ? c[0] === way : c[0] === 'icam' || c[0] === 'xview')).map((c) => c[1] + '/' + c[2]);
    return u;
}

module.exports = [
    ['a state as names, numbers, or inside its struct', () => {
        assert.deepStrictEqual(stateOf({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3 }), { app: 51, mode: 50, view: 3 });
        assert.deepStrictEqual(stateOf({ currentState: { application: 51, mode: 50, perspective: 4 } }), { app: 51, mode: 50, view: 4 });
        assert.deepStrictEqual(stateOf({ application: 'OFF' }), { app: 0, mode: undefined, view: 255 });
        assert.strictEqual(stateOf({ application: 'SOMETHING_NEW' }), null);
        assert.strictEqual(stateOf(null), null);
    }],
    ['a signal left: attached, asked once, on; after it the view stays a while, then the state from before is back', async () => {
        const u = start();
        await u.run({}, 1000);
        assert.deepStrictEqual(u.calls.map((c) => c[0]), ['attach'], 'driving: only attached');
        const s = await u.run({ side: 'left' }, 2000);
        assert.strictEqual(s.phase, 'on');
        assert.ok(s.tookMs <= 800, 'took ' + s.tookMs);
        assert.deepStrictEqual(u.asks(), ['51/3']);
        assert.strictEqual((await u.run({}, cfg.keepMs - 2000)).phase, 'kept');
        assert.strictEqual(u.state.perspective, 3);
        await u.run({}, 4000);
        assert.deepStrictEqual(u.asks(), ['51/3', '0/0']);
        assert.deepStrictEqual(u.state, OFF);
        assert.strictEqual(u.clients.length, 1, 'still driving: the client stays');
        assert.strictEqual(u.cam.status().phase, 'ready');
    }],
    ['left, then right, then left again: only the changes are asked, each on at once when it is still there', async () => {
        const u = start();
        await u.run({ side: 'left' }, 2000);
        assert.strictEqual((await u.run({ side: 'right' }, 2000)).phase, 'on');
        await u.run({}, 5000);
        const s = await u.run({ side: 'right' }, 400);
        assert.strictEqual(s.phase, 'on');
        assert.ok(s.tookMs <= 200);
        await u.run({ side: 'left' }, 2000);
        assert.deepStrictEqual(u.asks(), ['51/3', '51/4', '51/3']);
    }],
    ['the unit starts for 10 s after the attach: nothing asked until it is there', async () => {
        const u = start({ startMs: 10000 });
        const s = await u.run({ side: 'right' }, 9000);
        assert.strictEqual(s.phase, 'starting');
        assert.deepStrictEqual(u.asks(), []);
        assert.strictEqual((await u.run({ side: 'right' }, 3000)).phase, 'on');
        assert.deepStrictEqual(u.asks(), ['51/4']);
    }],
    ['ICAM2Proxy ignored (as on an X6): XView3D after a few asks, and it is remembered', async () => {
        const u = start({ works: { icam: false, xview: true } });
        const s = await u.run({ side: 'left' }, (cfg.askTries + 3) * 1000);
        assert.strictEqual(s.phase, 'on');
        assert.strictEqual(u.asks('icam').length, cfg.askTries);
        assert.strictEqual(u.asks('xview').length, 1);
        assert.strictEqual(u.memo().way, 'xview');
        const v = start({ works: { icam: false, xview: true } }, u.memo());
        v.cam.state('icam', OFF);
        await v.run({ side: 'left' }, 2000);
        assert.strictEqual(v.asks('icam').length, 0, 'the next start asks the way that worked');
        assert.strictEqual(v.cam.status().phase, 'on');
    }],
    ['a client that stopped counting (a G05, attached as the parking view came on): a new one after two asks in vain, once', async () => {
        const u = start();
        await u.run({}, 600);
        u.deaf.push(u.clients[0]);
        const s = await u.run({ side: 'left' }, 3000);
        assert.deepStrictEqual(u.calls.map((c) => c[0]), ['attach', 'unheard', 'unheard', 'detach', 'attach', 'icam']);
        assert.deepStrictEqual([s.phase, s.way], ['on', 'icam']);
        assert.ok(s.tookMs <= 2400, 'on after ' + s.tookMs + ' ms');
        // asks in vain for another reason: let go once for that signal, not again and again
        const v = start({ works: {} });
        await v.run({ side: 'left' }, 2 * cfg.askTries * (cfg.askEveryMs + 100) + 2000);
        assert.strictEqual(v.calls.filter((c) => c[0] === 'detach').length, 1);
    }],
    ['after a parking view: a new client before the next signal, whenever the old one was attached', async () => {
        for (const during of [false, true]) {
            const u = start(during ? { state: { application: 1, mode: 0, perspective: 3 } } : {});
            await u.run({}, 1000);
            if (!during) { u.set({ application: 1, mode: 0, perspective: 3 }); await u.run({}, 3000); }
            assert.deepStrictEqual(u.calls.map((c) => c[0]), ['attach'], 'nothing while it is on');
            u.deaf = u.clients.slice();
            u.set(OFF);
            await u.run({}, 1000);
            assert.deepStrictEqual(u.calls.map((c) => c[0]), ['attach', 'detach', 'attach']);
            const s = await u.run({ side: 'right' }, 1000);
            assert.strictEqual(s.phase, 'on');
            assert.ok(s.tookMs <= 600, 'on after ' + s.tookMs + ' ms');
        }
    }],
    ['a car with only one of the two services', async () => {
        const x = start({ there: { icam: false, xview: true } });
        assert.strictEqual((await x.run({ side: 'left' }, 5000)).phase, 'on');
        assert.deepStrictEqual(x.calls.map((c) => c[0]), ['xview']);
        const i = start({ there: { icam: true, xview: false } });
        assert.strictEqual((await i.run({ side: 'left' }, 3000)).phase, 'on');
        const n = start({ there: { icam: false, xview: false } });
        assert.strictEqual((await n.run({ side: 'left' }, 3000)).phase, 'none');
        assert.deepStrictEqual(n.calls, []);
    }],
    ['neither way gives it: said so, and only now and then tried again', async () => {
        const u = start({ works: {} });
        const s = await u.run({ side: 'left' }, 2 * cfg.askTries * (cfg.askEveryMs + 100) + 2000);
        assert.strictEqual(s.phase, 'refused');
        const n = u.asks().length;
        assert.strictEqual(n, 2 * cfg.askTries);
        await u.run({ side: 'left' }, cfg.refusedMs - 4000);
        assert.strictEqual(u.asks().length, n, 'a pause');
        await u.run({ side: 'left' }, 5000);
        assert.ok(u.asks().length > n, 'tried again');
    }],
    ['never over a parking view or a crash recording; asked when it is over', async () => {
        for (const app of [1, 2, 3, 20, 60, 52]) {
            const u = start({ state: { application: app, mode: 1, perspective: 3 } });
            const s = await u.run({ side: 'left' }, 8000);
            assert.strictEqual(s.phase, app === 52 ? 'crash' : 'parking', 'app ' + app);
            assert.deepStrictEqual(u.asks(), [], 'app ' + app);
            u.set(OFF);
            assert.strictEqual((await u.run({ side: 'left' }, 2000)).phase, 'on');
        }
    }],
    ['a parking view that comes while ours shows: ours is forgotten, nothing asked over it, nothing put back', async () => {
        const u = start();
        await u.run({ side: 'left' }, 2000);
        u.set({ application: 3, mode: 1, perspective: 0 });
        assert.strictEqual((await u.run({ side: 'left' }, 3000)).phase, 'parking');
        await u.run({}, cfg.keepMs + 5000);
        assert.deepStrictEqual(u.asks(), ['51/3']);
        assert.strictEqual(u.state.application, 3);
        // and after it, a state from before this app is not brought back either
        u.set(OFF);
        await u.run({}, 5000);
        assert.deepStrictEqual(u.asks(), ['51/3']);
    }],
    ['another app\'s view (the drive recorder): left alone; used when it already has the side', async () => {
        const u = start({ state: { application: 51, mode: 50, perspective: 7 } });
        assert.strictEqual((await u.run({ side: 'left' }, 5000)).phase, 'other');
        assert.deepStrictEqual(u.asks(), []);
        u.set({ application: 51, mode: 50, perspective: 6 });
        assert.strictEqual((await u.run({ side: 'left' }, 1000)).phase, 'on');
        await u.run({}, cfg.keepMs + 5000);
        assert.deepStrictEqual(u.asks(), [], 'not ours: not given back');
        assert.strictEqual(u.state.perspective, 6);
    }],
    ['in P for a while: given back and let go; driving again: attached again', async () => {
        const u = start();
        await u.run({ side: 'left' }, 2000);
        await u.run({ ready: false }, cfg.parkedMs - 2000);
        assert.strictEqual(u.clients.length, 1);
        await u.run({ ready: false }, 8000);
        assert.deepStrictEqual(u.state, OFF);
        assert.deepStrictEqual(u.clients, []);
        await u.run({}, 1000);
        assert.strictEqual(u.clients.length, 1);
    }],
    ['a unit that does not take its state back: the client is let go instead', async () => {
        const u = start();
        await u.run({ side: 'left' }, 2000);
        u.opts.works = {};
        await u.run({}, cfg.keepMs + cfg.backMs + 2000);
        assert.strictEqual(u.calls.filter((c) => c[0] === 'detach').length, 1);
    }],
    ['no state read yet: nothing is asked', async () => {
        const u = start({ mute: true });
        u.silent = true;
        assert.strictEqual((await u.run({ side: 'left' }, 8000)).phase, 'starting');
        assert.deepStrictEqual(u.asks(), []);
        u.silent = false;
        assert.strictEqual((await u.run({ side: 'left' }, 4000)).phase, 'on');
    }],
    ['a unit that does not notify: the state is read while a side is wanted', async () => {
        const u = start({ notify: false });
        const s = await u.run({ side: 'right' }, 3000);
        assert.strictEqual(s.phase, 'on');
        assert.strictEqual(u.asks().length, 1);
    }],
    ['after a crash of the app: its old client let go, its old view given back', async () => {
        const u = start({ state: { application: 51, mode: 50, perspective: 3 } }, { way: 'xview', mine: [3], cookie: 77 });
        await u.run({}, 3000);
        assert.deepStrictEqual(u.calls[0], ['detach', 77]);
        assert.deepStrictEqual(u.asks('xview'), ['0/0']);
        assert.strictEqual(u.state.application, 0);
        // without the memo the same view is another app's: not touched
        const v = start({ state: { application: 51, mode: 50, perspective: 3 } });
        await v.run({}, 5000);
        assert.deepStrictEqual(v.asks(), []);
    }],
    ['the view of a crash is not forgotten while the unit has not answered', async () => {
        const u = start({ mute: true, state: { application: 51, mode: 50, perspective: 4 } }, { way: 'xview', mine: [4], cookie: null });
        u.silent = true;
        await u.run({}, 6000);
        u.silent = false;
        await u.run({}, 6000);
        assert.strictEqual(u.state.application, 0);
    }],
    ['the app stops: the state from before and the detach go out at once, then nothing more', async () => {
        const u = start();
        await u.run({ side: 'left' }, 2000);
        const n = u.calls.length;
        u.cam.release();
        await Promise.resolve(); await Promise.resolve();
        assert.deepStrictEqual(u.calls.slice(n).map((c) => c[0]).sort(), ['detach', 'icam']);
        await u.run({ side: 'left' }, 5000);
        assert.strictEqual(u.calls.length, n + 2);
    }],
    ['"always": both sides in turn asked while driving, no ask at the signal', async () => {
        const u = start();
        await u.run({ always: true }, 3000);
        assert.deepStrictEqual(u.asks(), ['51/6']);
        const s = await u.run({ always: true, side: 'left' }, 400);
        assert.strictEqual(s.phase, 'on');
        assert.ok(s.tookMs <= 200);
        await u.run({ always: true, side: 'right' }, 400);
        assert.deepStrictEqual(u.asks(), ['51/6']);
    }],
    ['a service that throws or never answers does not stop the asking', async () => {
        const u = start();
        const real = u.svc.icam.attach;
        u.svc.icam.attach = () => { throw new Error('no'); };
        await u.run({ side: 'left' }, 3000);
        assert.strictEqual(u.cam.status().phase, 'on', 'over the other way');
        u.svc.icam.attach = real;
        await u.run({ side: 'left' }, cfg.attachRetryMs);
        assert.strictEqual(u.clients.length, 1);
    }],
];
