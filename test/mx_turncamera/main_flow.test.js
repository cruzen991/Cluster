'use strict';
/*
 * main.js on a made-up car: the kit's mgu.run replaced, the turn signal, the speed and the gear sent by hand, a camera
 * unit that answers, and a real unix socket in the video program's place. Checks what reaches the two of them.
 */
const assert = require('assert');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const Module = require('module');
const R = require('../../tools/kitpath');
const APP = path.join(R, 'apps', 'mx_turncamera');

const wait = (ms) => new Promise((res) => setTimeout(res, ms));
const until = async (f, what, tries) => { for (let i = 0; i < (tries || 300); i++) { if (f()) return; await wait(10); } throw new Error('never: ' + what); };
const quiet = { info() {}, warn() {}, error(e) { throw new Error(e); } };
const LIGHT = 'de.bmw.body.Light', V2 = 'de.bmw.infotainment.vehicle.Vehicle2', VI = 'de.bmw.infrastructure.VehicleInformation';
const SESSION = 'de.bmw.infotainment.personalization.SessionManager';
const ICAM = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', XV = 'de.bmw.dass.XView3D';

async function boot(o) {
    o = o || {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turncamera-main-')), sockPath = path.join(dir, 's.sock');
    const h = { got: [], calls: [], errors: [], handlers: {}, state: { application: 'OFF', mode: 0, perspective: 0 }, model: null, conn: null, timers: [] };
    h.server = net.createServer((c) => {
        let buf = '';
        h.conn = c;
        c.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); l.forEach((x) => h.got.push(JSON.parse(x))); });
        c.on('error', () => {});
    });
    if (!o.noProgram) await new Promise((res) => h.server.listen(sockPath, res));
    const setState = (s) => { h.state = s; [[ICAM, 'currentState'], [XV, 'CurrentState']].forEach((i) => { if (h.handlers[i[0]]) h.handlers[i[0]][i[1]](s); }); };
    h.setState = setState;

    let started = null;
    Object.keys(require.cache).forEach((k) => { if (k.indexOf(APP) === 0) delete require.cache[k]; });
    const real = Module._resolveFilename;
    Module._resolveFilename = function (req) { return req === './kit/mgu' ? 'fake:mgu' : real.apply(this, arguments); };
    require.cache['fake:mgu'] = { id: 'fake:mgu', filename: 'fake:mgu', loaded: true, exports: { run(app) { started = app; } } };
    const cfg = require(path.join(APP, 'config'));
    cfg.socket = sockPath; cfg.askEveryMs = 100; cfg.guestAfterMs = o.guestAfterMs || 0;
    const P = require(path.join(APP, 'pages'));
    const draw = P.draw;
    P.draw = (cv, t, m) => { h.model = m; return draw(cv, t, m); };
    require(path.join(APP, 'main'));
    Module._resolveFilename = real;
    const { Canvas } = require(path.join(R, 'kit', 'runtime', 'canvas'));
    const values = Object.assign({ active: true, drivers: 'all', mirror: false, hold: '0', minSpeed: '0', ready: 'signal' }, o.settings), onChange = [];
    const realInterval = global.setInterval;
    global.setInterval = function () { const t = realInterval.apply(this, arguments); h.timers.push(t); return t; };
    const ctx = {
        log: Object.assign({}, quiet, { error: (e) => h.errors.push(e) }), dataDir: dir, spec: { version: 'test' }, theme: () => ({ accent: '#4d9fff', text: '#ffffff' }),
        canvas: (w, hh) => { const cv = new Canvas(w, hh); cv.own = true; cv.target = () => cv; return cv; },
        ui: { isVisible: () => true, image() {}, onVisible() {}, onFocus() {} },
        settings: { get: (k) => values[k], set(k, v) { values[k] = v; onChange.forEach((f) => f(k)); }, onChange: (f) => onChange.push(f) },
        signals: {
            watch(iface, inst, on) { h.handlers[iface] = on; return Promise.resolve({ available: true, proxy: { iface, getValue: () => Promise.resolve(h.state) } }); },
            on(p, event, fn) { h.handlers[p.iface][event] = fn; return Promise.resolve(); },
            call(p, method, params) {
                h.calls.push([method, params]);
                if (method === 'clientAttach') return Promise.resolve({ cookie: 5 });
                if (method === 'changeState' || method === 'changePerspective') { const s = params.desiredState || params.xView3DState; setTimeout(() => setState(s), 30); }
                return Promise.resolve({});
            },
        },
        app: { on(ev, fn) { h['on' + ev] = fn; } },
    };
    h.ctx = ctx; h.dir = dir;
    await started.start(ctx);
    global.setInterval = realInterval;
    h.signal = (v) => h.handlers[LIGHT].StatusFunctionsIndicators({ activeFunctionIndicateDirection: v });
    h.speed = (kmh) => h.handlers[V2].statusCarSpeed2({ speedVehicleCentreOfGravity: kmh * 64 });
    h.stage = (s) => h.handlers[VI].statusGearboxDrive({ statusActualStageDrive: s });
    h.signIn = (id) => h.handlers[SESSION].currentUserOnChange({ currentUserAccountReference: 'some.UserAccountManager.' + id });
    h.ops = () => h.got.map((m) => m.op + (m.camera ? ' ' + m.camera : ''));
    h.end = async () => { h.timers.forEach(clearInterval); if (h.onshutdown) h.onshutdown(); await wait(20); if (h.conn) h.conn.destroy(); if (!o.noProgram) await new Promise((res) => h.server.close(res)); assert.deepStrictEqual(h.errors, []); };
    await wait(20);
    setState(h.state);
    if (!o.noProgram) await until(() => h.got.length, 'hello');
    return h;
}

module.exports = [
    ['a drive: the left signal asks for the left camera and shows it, the right one the right, after it nothing', async () => {
        const h = await boot();
        h.stage('D'); h.speed(80);
        await until(() => h.calls.some((c) => c[0] === 'clientAttach'), 'attached while driving');
        h.signal('TIPPBLINKEN_LINKS');
        await until(() => h.ops().indexOf('show left') > 0, 'show left');
        const show = h.got.filter((m) => m.op === 'show')[0];
        assert.deepStrictEqual(show.box, { x: 0, y: 0, w: 1088, h: 480 }, 'the whole map');
        assert.strictEqual(show.lit, undefined, 'the cluster fades the sides itself');
        assert.deepStrictEqual([show.mirror, show.zoom, show.across, show.down, show.lease], [false, 100, 0, 50, 1500]);
        await until(() => h.state.perspective === 3, 'the left camera asked');
        await until(() => h.model.cam.phase === 'on', 'on');
        assert.strictEqual(h.model.now.side, 'left');
        h.signal('TIPPBLINKEN_RECHTS');
        await until(() => h.state.perspective === 4, 'the right camera asked');
        assert.strictEqual(h.got[h.got.length - 1].camera, 'right');
        assert.deepStrictEqual(h.got[h.got.length - 1].box, show.box);
        h.signal('BLINKEN_AUS');
        await until(() => h.ops().pop() === 'hide', 'hide');
        assert.strictEqual(h.ops().filter((x) => x === 'hide').length, 1);
        await h.end();
        assert.ok(h.calls.some((c) => c[0] === 'clientDetach'), 'let go at the end');
        assert.strictEqual(h.ops().pop(), 'hide');
    }],
    ['the stalk pushed all the way, braking for the turn: one picture from the first flash to the last', async () => {
        const h = await boot({ settings: { minSpeed: '30', hold: '1' } });
        h.stage('D'); h.speed(80);
        h.signal('DAUERBLINKEN_LINKS');
        await until(() => h.ops().pop() === 'show left', 'show');
        await until(() => h.model.cam.phase === 'on', 'on');
        const n = h.got.length, c = h.calls.length, from = Date.now();
        // the car sends the same value again at each flash; here slowing down to a stop, longer than a tap and what is held after it
        for (let i = 0; i < 12; i++) { h.speed(Math.max(0, 80 - 10 * i)); h.signal('DAUERBLINKEN_LINKS'); await wait(300); }
        const lasted = Date.now() - from, shows = h.got.slice(n);
        assert.ok(shows.every((m) => m.op === 'show' && m.camera === 'left'), h.ops().slice(n).join());
        assert.ok(shows.length >= lasted / 800, 'the lease renewed: ' + shows.length + ' times in ' + lasted + ' ms');
        assert.deepStrictEqual([h.model.now.why, h.model.cam.phase], ['turn', 'on']);
        assert.ok(h.calls.slice(c).every((x) => !/^change/.test(x[0])), 'the camera is not asked for again: it is on');
        h.signal('BLINKEN_AUS');
        await wait(500);
        assert.strictEqual(h.ops().pop(), 'show left', 'held on for a second');
        await until(() => h.ops().pop() === 'hide', 'hide');
        h.signal('DAUERBLINKEN_LINKS');                       // standing now: the lowest speed counts for a new one
        await wait(500);
        assert.strictEqual(h.ops().pop(), 'hide');
        assert.strictEqual(h.model.now.why, 'slow');
        await h.end();
    }],
    ['R, the hazard lights and "off" take the picture away at once', async () => {
        const h = await boot({ settings: { hold: '5' } });
        const shows = async (f, back) => {
            h.stage('D'); h.speed(20); h.signal('DAUERBLINKEN_LINKS');
            await until(() => h.ops().pop() === 'show left', 'show');
            const n = h.got.length;
            f();
            await until(() => h.got.slice(n).some((m) => m.op === 'hide'), 'hide');
            back();
        };
        await shows(() => h.stage('R'), () => h.stage('D'));
        await shows(() => h.signal('WARNBLINKEN_MANUELL'), () => {});
        await shows(() => h.ctx.settings.set('active', false), () => h.ctx.settings.set('active', true));
        await h.end();
    }],
    ['only in D: a signal in P asks for nothing and shows nothing, and D shows it at once; leaving D takes it away', async () => {
        const h = await boot({ settings: { hold: '5' } });
        h.gear = (v) => h.handlers[VI].DataPowerTrain2({ statusGearSelectionDrive: v });      // as this car sends it
        h.gear('INITIALISIERUNG'); h.speed(0); h.signal('DAUERBLINKEN_LINKS');
        await wait(300);
        assert.strictEqual(h.model.now.why, 'gear', 'no gear told yet');
        h.gear('P');
        await wait(300);
        assert.deepStrictEqual(h.calls, [], 'the camera unit is left alone');
        assert.ok(!h.ops().some((x) => /show/.test(x)));
        for (const out of ['N', 'R', 'P', 'NP']) {
            h.gear('_1');
            await until(() => h.ops().pop() === 'show left', 'show in D');
            h.gear(out);
            await until(() => h.ops().pop() === 'hide', 'hide in ' + out);
        }
        await h.end();
    }],
    ['each driver profile with its own switch: on for the one who chose it, off for the others until they switch it on', async () => {
        const h = await boot(), set = h.ctx.settings, shown = async () => { const n = h.got.length; h.signal('DAUERBLINKEN_LINKS'); await wait(300); const s = h.got.slice(n).some((m) => m.op === 'show'); h.signal('BLINKEN_AUS'); await wait(30); return s; };
        h.stage('D'); h.speed(50); h.signIn('i02');
        assert.strictEqual(await shown(), true);
        h.signIn('i01');
        assert.strictEqual(await shown(), true, 'one switch for everyone: no matter who drives');
        h.signIn('i02');
        set.set('drivers', 'own');
        assert.strictEqual(set.get('active'), true, 'who chose it keeps it');
        assert.strictEqual(await shown(), true);
        for (const id of ['i01', 'guest']) {
            h.signIn(id);
            assert.strictEqual(set.get('active'), false, 'the switch in the menu is ' + id + '\'s');
            assert.strictEqual(await shown(), false, id);
            await until(() => h.model.own === true && h.model.active === false, 'the page knows');
        }
        set.set('active', true);                              // the guest wants it too
        assert.strictEqual(await shown(), true);
        h.signIn('i01'); assert.strictEqual(set.get('active'), false);
        h.signIn('i02'); assert.strictEqual(set.get('active'), true);
        set.set('active', false);                             // and this one no longer
        h.signIn('guest'); assert.strictEqual(set.get('active'), true);
        h.signIn('i02'); assert.strictEqual(set.get('active'), false);
        const kept = JSON.parse(fs.readFileSync(path.join(h.dir, 'drivers.json'), 'utf8'));
        assert.deepStrictEqual(Object.keys(kept.on).map((k) => k.split('.').pop() + ' ' + kept.on[k]).sort(), ['guest true', 'i02 false']);
        // one for everyone again: as it stands now
        h.signIn('guest');
        set.set('drivers', 'all');
        h.signIn('i01');
        assert.strictEqual(set.get('active'), true);
        assert.strictEqual(await shown(), true);
        await h.end();
    }],
    ['the guest signed in for a moment before the driver: the switch does not move; the guest who stays gets its own', async () => {
        const h = await boot({ guestAfterMs: 1500 }), set = h.ctx.settings, moved = [];
        h.signIn('i02');
        set.set('drivers', 'own');
        set.onChange((k) => moved.push(k + ' ' + set.get(k)));
        h.signIn('guest'); await wait(600);
        h.signIn('i02'); await wait(1600);
        assert.deepStrictEqual(moved, []);
        h.signIn('guest');
        await until(() => moved.length, 'the guest counts', 4000);
        assert.deepStrictEqual(moved, ['active false']);
        h.signIn('i02');
        assert.deepStrictEqual(moved, ['active false', 'active true'], 'the driver at once');
        await h.end();
    }],
    ['the test on the page, the cut and the mirror setting reach the program', async () => {
        const h = await boot({ settings: { active: false } });
        h.stage('P'); h.speed(0);
        await until(() => h.model, 'a page');
        h.model.act.test('right');
        await until(() => h.ops().pop() === 'show right', 'show');
        h.model.act.step('zoom', 1); h.model.act.step('across', 1);
        await until(() => { const m = h.got[h.got.length - 1]; return m.zoom === 110 && m.across === 5; }, 'the cut');
        assert.strictEqual(h.got[h.got.length - 1].mirror, false);
        h.ctx.settings.set('mirror', true);
        await until(() => { const m = h.got[h.got.length - 1]; return m.mirror === true; }, 'mirror');
        assert.ok(fs.existsSync(path.join(h.dir, 'view.json')));
        h.model.act.reset();
        h.model.act.test('right');
        await until(() => h.ops().pop() === 'hide', 'hide');
        await h.end();
    }],
    ['without the video program, the turn signal or any camera service: no error, the page says it', async () => {
        const h = await boot({ noProgram: true });
        h.stage('D'); h.speed(50); h.signal('DAUERBLINKEN_LINKS');
        h.setState(undefined); h.handlers[V2].statusCarSpeed2(undefined); h.handlers[VI].DataPowerTrain2(null); h.signal(undefined);
        await until(() => h.model && h.model.program === false, 'a page');
        h.signal('DAUERBLINKEN_LINKS');
        await wait(700);
        h.stage('P'); h.speed(0); h.signal('BLINKEN_AUS');
        h.model.act.test('right');
        await wait(300);
        await h.end();
        assert.deepStrictEqual(h.calls, [], 'nothing to show: the camera unit is left alone');
    }],
    ['the video program comes during a drive: the camera is asked for only then; gone again, no more asks', async () => {
        const h = await boot({ noProgram: true });
        h.stage('D'); h.speed(60); h.signal('DAUERBLINKEN_RECHTS');
        await wait(300);
        assert.deepStrictEqual(h.calls, []);
        await new Promise((res) => h.server.listen(path.join(h.dir, 's.sock'), res));
        await until(() => h.state.perspective === 4, 'the right camera asked', 500);
        await until(() => h.ops().indexOf('show right') > 0, 'show right');
        h.conn.destroy();
        await new Promise((res) => h.server.close(res));
        await until(() => h.model.program === false, 'the program gone');
        const asks = () => h.calls.filter((c) => /^change/.test(c[0])).length;
        const n = asks();
        h.signal('DAUERBLINKEN_LINKS');
        await wait(400);
        assert.strictEqual(asks(), n);
        await h.end();
    }],
];
