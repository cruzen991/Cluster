'use strict';
/**
 * TurnCamera (mx_turncamera) - with the turn signal on, the side camera of that side on the instrument cluster, in the
 * place of the map, like a blind-spot view monitor.
 *
 *   turn.js      the turn signal (body controller)
 *   drive.js     the speed and the selector's position
 *   decide.js    which side to show now, or none (only in D; hazards, the lowest speed, the hold after the signal)
 *   camera.js    the camera unit asked for that side and given back, over camsvc.js; never over a parking view
 *   link.js      the video program (native/turncamera-video): receives the stream, draws the side on the cluster
 *   view.js      where on the map, and which part of the camera's picture
 *   drivers.js   the camera switched on or off by each BMW driver profile for itself
 *   pages.js     the app's page: a test of both sides, the cut, what works
 *   shot.js      a drawing of what a side camera sees, for the page
 *
 * Runs from the platform's start (autostart). Every callback goes through guard(): nothing may throw out (three app
 * crashes in ~33 s wipe every app). Node 8.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const cfg = require('./config');
const T = require('./turn');
const P = require('./pages');
const { createDrive } = require('./drive');
const { createDecider } = require('./decide');
const { createCamera } = require('./camera');
const { createService } = require('./camsvc');
const { createLink } = require('./link');
const { createView } = require('./view');
const { createDrivers } = require('./drivers');

const LIGHT = 'de.bmw.body.Light';
const SESSION = 'de.bmw.infotainment.personalization.SessionManager';
const TICK_MS = 200;              // the lease, the asks, the holds; a signal or R acts at once
const PLACE = { box: { x: 0, y: 0, w: cfg.map.w, h: cfg.map.h } };       // the whole map

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const guard = (name, fn) => function () {
            try { return fn.apply(this, arguments); } catch (e) { log.error('error in ' + name + ': ' + (e && e.stack || e)); return undefined; }
        };
        try {
            const dir = ctx.dataDir || null, memoFile = dir ? path.join(dir, 'camera.json') : null;
            let memo = null;
            try { if (memoFile && fs.existsSync(memoFile)) memo = JSON.parse(fs.readFileSync(memoFile, 'utf8')); } catch (e) { log.warn('camera.json not read: ' + e.message); }
            // a client and a view left over are this app's only until the head unit starts again: then the numbers are given anew
            let boot = null;
            try { boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch (e) { /* not on the head unit */ }
            if (memo && (memo.boot || null) !== boot) memo = { way: memo.way };
            const saveMemo = (m) => {
                if (!memoFile) return;
                try { fs.writeFileSync(memoFile + '.tmp', JSON.stringify(Object.assign({ boot }, m))); fs.renameSync(memoFile + '.tmp', memoFile); } catch (e) { log.warn('camera.json not saved: ' + e.message); }
            };
            const get = (k) => settings.get(k);

            /* ---------- the car ---------- */
            let turn = null, turnAt = 0;
            const seen = [];
            const drive = createDrive({ signals: ctx.signals, log, guard, onStage: () => tick() });
            ctx.signals.watch(LIGHT, '1', { StatusFunctionsIndicators: guard('turn signal', (v) => {
                const raw = T.rawOf(v);
                if (seen.length < 30 && seen.indexOf(String(raw)) < 0) { seen.push(String(raw)); log.info('turn signal: the car sends ' + JSON.stringify(raw)); }
                const t = T.turnOf(v);
                turnAt = Date.now();
                if (t !== turn) { turn = t; tick(); }
            }) }, log).then(guard('turn watch', (s) => { if (s.error) log.warn('turn signal: ' + s.error); }), (e) => log.warn('turn signal: ' + e));

            /* ---------- the camera, the video program ---------- */
            const view = createView({ file: dir ? path.join(dir, 'view.json') : null, log });
            let cam = null;
            const svc = createService({ signals: ctx.signals, log, guard, onState: (which, v) => { if (cam) cam.state(which, v); } });
            cam = createCamera({ svc, cfg, log, memo, onMemo: saveMemo });
            const link = createLink({ cfg, log, guard, app: 'mx_turncamera', onState: guard('program state', () => changed()) });
            const decide = createDecider(cfg);

            /* ---------- what to show ---------- */
            let now0 = { side: null, why: 'idle', test: false }, said = '';
            const tick = guard('tick', () => {
                const t = Date.now(), d = drive.get();
                const at = { active: get('active') !== false, turn, stage: d.stage, speed: d.speed, minSpeed: Number(get('minSpeed')) || 0, holdMs: (Number(get('hold')) || 0) * 1000 };
                now0 = decide.step(at, t);
                const driving = d.stage === 'D';
                const on = at.active || now0.test;
                // without the video program there is nothing to show: the camera unit is left alone
                const up = link.up();
                cam.tick({ ready: up && ((driving && on) || now0.test), side: up ? now0.side : null, always: get('ready') === 'always' }, t);
                // the program draws only frames of this side, so it may wait for the camera unit to change over
                link.tick(now0.side ? Object.assign({ camera: now0.side, mirror: get('mirror') === true }, PLACE, view.get()) : null, t);
                const key = now0.side + '|' + now0.why + '|' + cam.status().phase;
                if (key !== said) { said = key; log.info('show: ' + (now0.side || 'nothing') + ' (' + now0.why + '), camera ' + cam.status().phase); changed(); }
            });
            setInterval(tick, TICK_MS);

            /* ---------- the driver profile ---------- */
            const drivers = createDrivers({ file: dir ? path.join(dir, 'drivers.json') : null, log, guestAfterMs: cfg.guestAfterMs });
            const own = () => get('drivers') === 'own';
            let following = false;
            // each has its own switch: the one in the menu is that of who is signed in
            const follow = guard('driver profile', () => {
                const now = get('active') !== false;
                if (!own() || drivers.choice(now) === now) return;
                log.info('driver profile: the camera is ' + (now ? 'off' : 'on') + ' for this one');
                following = true;
                try { settings.set('active', !now); } finally { following = false; }
            });
            const another = (is) => { if (is) { log.info('driver profile: ' + drivers.who()); follow(); } };
            const onSession = guard('signed in', (v) => another(drivers.seen(v, Date.now())));
            setInterval(guard('guest', () => another(drivers.settle(Date.now()))), 1000);
            ctx.signals.watch(SESSION, SESSION, { currentUserAccountReference: onSession }, log, { pollMs: 30000 }).then(guard('session', (s) => {
                if (s.error) log.warn('driver profile: ' + s.error);
                if (s.proxy) ctx.signals.on(s.proxy, 'currentUserOnChange', onSession, log).catch((e) => log.warn('driver profile: ' + e));
            }), (e) => log.warn('driver profile: ' + e));

            /* ---------- the screen ---------- */
            const acts = {
                test: guard('test', (side) => { decide.test(side, Date.now()); tick(); changed(); }),
                step: guard('step', (k, dir2) => { if (view.step(k, dir2)) { tick(); changed(); } }),
                reset: guard('reset', () => { view.reset(); tick(); changed(); }),
            };
            function model() {
                const d = drive.get();
                return { act: acts, now: now0, turn, turnSeen: turnAt > 0, speed: d.speed, stage: d.stage, active: get('active') !== false, cam: cam.status(), program: link.up(), state: link.state(), view: view.get(),
                    mirror: get('mirror') === true, own: own(), cfg };
            }
            let queued = false;
            const draw = guard('draw', () => {
                queued = false;
                if (!ui.isVisible('MAIN')) return undefined;
                const cv = ctx.canvas(1600, 520).clear(P.BG);
                P.draw(cv, ctx.theme(), model());
                return ui.image('MAIN_GFX', cv);
            });
            function changed() { if (!queued) { queued = true; setTimeout(draw, 0); } }
            setInterval(guard('redraw', () => { if (ui.isVisible('MAIN')) changed(); }), 1000);
            ui.onVisible(guard('visible', (name, on) => { if (name === 'MAIN' && on) changed(); }));
            if (ctx.onLayout) ctx.onLayout(guard('layout', changed));
            if (ui.onFocus) ui.onFocus(guard('focus', (name, on) => { if (name === 'MAIN' && on) changed(); }));
            settings.onChange(guard('settings', (k) => {
                log.info('setting ' + k + ' = ' + get(k));
                // switched by the one signed in, or just given to each: that one keeps it as it stands
                if (own() && (k === 'drivers' || (k === 'active' && !following))) drivers.switched(get('active') !== false);
                tick(); changed();
            }));

            /* ---------- the log, the end ---------- */
            setInterval(guard('status', () => log.info('status: ' + JSON.stringify({ show: now0, cam: cam.status(), program: link.up(), state: link.state() }))), cfg.statusLogMs);
            // the platform stops the app 200 ms after 'shutdown': the camera given back first
            if (ctx.app && ctx.app.on) ctx.app.on('shutdown', guard('shutdown', () => { link.close(); cam.release().catch(() => {}); }));
            process.on('exit', () => { try { link.close(); } catch (e) { /* exiting */ } });

            changed();
            log.info('started: TurnCamera ' + ((ctx.spec && ctx.spec.version) || '?') + (get('active') === false ? ', switched off' : ''));
        } catch (e) {
            log.error('start: ' + (e && e.stack || e));
        }
    },
});
