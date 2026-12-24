'use strict';
/* link.js against a real unix socket (as the video program opens one), and camsvc.js against a made-up binding. */
const assert = require('assert');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const R = require('../../tools/kitpath');
const A = path.join(R, 'apps', 'mx_turncamera');
const { createLink } = require(path.join(A, 'link'));
const { createService, cookieOf } = require(path.join(A, 'camsvc'));

const quiet = { info() {}, warn() {}, error() {} };
const guard = (n, fn) => function () { return fn.apply(this, arguments); };
const wait = (ms) => new Promise((res) => setTimeout(res, ms));

function program() {
    const p = { got: [], conns: [], path: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'turncamera-video-')), 's.sock') };
    p.server = net.createServer((c) => {
        p.conns.push(c);
        let buf = '';
        c.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); l.forEach((x) => p.got.push(JSON.parse(x))); });
        c.on('error', () => {});
    });
    p.listen = () => new Promise((res) => p.server.listen(p.path, res));
    p.say = (s) => p.conns[p.conns.length - 1].write(s);
    p.stop = () => { p.conns.forEach((c) => c.destroy()); return new Promise((res) => p.server.close(res)); };
    return p;
}
const cfgOf = (p) => ({ socket: p.path, leaseMs: 1500, renewMs: 400, retryMs: 3000 });
const LEFT = { camera: 'left', box: { x: 0, y: 0, w: 1088, h: 480 }, lit: { x: 270, w: 548 }, zoom: 100, across: 0, down: 50, mirror: true };

module.exports = [
    ['hello, show with its lease, renewed; a change at once; hide once', async () => {
        const p = program();
        await p.listen();
        const l = createLink({ cfg: cfgOf(p), log: quiet, guard, app: 'mx_turncamera' });
        l.tick(LEFT, 0);
        await wait(40);
        assert.deepStrictEqual(p.got, [{ op: 'hello', v: 1, app: 'mx_turncamera' }]);
        assert.strictEqual(l.up(), true);
        l.tick(LEFT, 100); l.tick(LEFT, 300); l.tick(LEFT, 499); l.tick(LEFT, 500);
        l.tick(Object.assign({}, LEFT, { camera: 'right' }), 510);
        l.tick(null, 600); l.tick(null, 700);
        await wait(30);
        assert.deepStrictEqual(p.got.slice(1).map((m) => m.op + ' ' + (m.camera || '')), ['show left', 'show left', 'show right', 'hide ']);
        assert.deepStrictEqual(p.got[1], Object.assign({ op: 'show', lease: 1500 }, LEFT));
        l.close();
        await p.stop();
    }],
    ['its state comes back, also in pieces; nonsense is ignored', async () => {
        const p = program(), seen = [];
        await p.listen();
        const l = createLink({ cfg: cfgOf(p), log: quiet, guard, app: 'x', onState: (s) => seen.push(s) });
        l.tick(null, 0);
        await wait(30);
        p.say('{"v":1,"version":"0.1.0","state":{"shown":true,"si'); await wait(10);
        p.say('ze":"1280x480"}}\nnot json\n[]\n'); await wait(30);
        assert.deepStrictEqual(l.state(), { shown: true, size: '1280x480' });
        assert.strictEqual(l.version(), '0.1.0');
        assert.strictEqual(seen.length, 1);
        l.close();
        await p.stop();
    }],
    ['not there, or gone: said once, tried again now and then, and the picture asked for again', async () => {
        const p = program(), warns = [];
        const l = createLink({ cfg: cfgOf(p), log: Object.assign({}, quiet, { warn: (s) => warns.push(s) }), guard, app: 'x' });
        l.tick(LEFT, 0); await wait(20); l.tick(LEFT, 1000); await wait(20); l.tick(LEFT, 3000); await wait(20);
        assert.strictEqual(warns.length, 1);
        assert.strictEqual(l.up(), false);
        await p.listen();
        l.tick(LEFT, 6000); await wait(30); l.tick(LEFT, 6100); await wait(20);
        assert.deepStrictEqual(p.got.map((m) => m.op), ['hello', 'show']);
        p.conns[0].destroy(); await wait(30);
        assert.strictEqual(l.up(), false);
        assert.strictEqual(l.state(), null);
        l.tick(LEFT, 9100); await wait(30); l.tick(LEFT, 9200); await wait(20);
        assert.deepStrictEqual(p.got.map((m) => m.op), ['hello', 'show', 'hello', 'show']);
        l.close();
        await p.stop();
    }],
    ['the camera service: names first, numbers after a refusal, no second call after one that was never answered', async () => {
        const calls = [], states = [];
        let refuse = null;
        const handlers = {};
        const signals = {
            watch(iface, inst, h) { handlers[iface] = h; return Promise.resolve({ available: true, proxy: { iface, getValue: (f) => Promise.resolve({ read: f }) } }); },
            call(p, method, params, ms) { calls.push([method, params, ms]); return refuse ? refuse(method, params) : Promise.resolve(method === 'clientAttach' ? { cookie: 9 } : {}); },
        };
        const svc = createService({ signals, log: quiet, guard, onState: (w, v) => states.push([w, v]) });
        await svc.opened;
        assert.ok(svc.icam.ready() && svc.xview.ready());
        assert.strictEqual(await svc.icam.attach(), 9);
        await svc.icam.ask(9, { app: 51, mode: 50, view: 3 });
        assert.deepStrictEqual(calls[0].slice(0, 2), ['clientAttach', { type: 'CLIENT_INDIRECT' }]);
        assert.deepStrictEqual(calls[1].slice(0, 2), ['changeState', { cookie: 9, desiredState: { application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3 } }]);
        // refused as names: the same with numbers, and numbers from then on
        refuse = (m, p) => (typeof (p.xView3DState || {}).application === 'string' ? Promise.reject(new Error('type')) : Promise.resolve({}));
        await svc.xview.ask({ app: 51, mode: 50, view: 4 });
        await svc.xview.ask({ app: 0, mode: 0, view: 0 });
        assert.deepStrictEqual(calls.slice(2).map((c) => c[1].xView3DState.application), ['DR_ACTIVE', 51, 0]);
        svc.read(); await wait(20);
        assert.deepStrictEqual(states, [['icam', { read: 'currentState' }], ['xview', { read: 'CurrentState' }]]);
        // never answered: not called again with numbers
        const svc2 = createService({ signals, log: quiet, guard, onState() {} });
        await svc2.opened;
        calls.length = 0;
        refuse = () => new Promise((res, rej) => setTimeout(() => rej(new Error('timeout')), 1480));
        await assert.rejects(() => svc2.xview.ask({ app: 51, mode: 50, view: 4 }));
        assert.strictEqual(calls.length, 1);
    }],
    ['the cookie, however the answer is wrapped', () => {
        assert.strictEqual(cookieOf({ cookie: 5 }), 5);
        assert.strictEqual(cookieOf({ out: { cookie: 0 } }), 0);
        assert.strictEqual(cookieOf(12), 12);
        assert.strictEqual(cookieOf({ value: 3 }), 3);
        [null, undefined, {}, { a: 1, b: 2 }].forEach((x) => assert.strictEqual(cookieOf(x), null));
    }],
    ['a service the car has not: not ready, calls refused, nothing thrown', async () => {
        const signals = { watch: () => Promise.resolve({ error: 'no SOME/IP config', available: false, proxy: null }), call() { throw new Error('never'); } };
        const svc = createService({ signals, log: quiet, guard, onState() {} });
        await svc.opened;
        assert.ok(!svc.icam.ready() && !svc.xview.ready());
        svc.read();
        await assert.rejects(() => svc.icam.attach());
    }],
];
