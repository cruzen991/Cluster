'use strict';
/**
 * camera.js - asks the car's camera unit for a side camera and gives it back. Node 8, no dependencies, no timers of its
 * own: main.js calls tick() a few times a second.
 *
 *   const cam = createCamera({ svc, cfg, log, memo, onMemo });
 *   cam.state('icam' | 'xview', v)               a state the camera unit sent or was read (camsvc.js)
 *   cam.tick({ ready, side, always }, now)       ready: the car is being driven (or the test is on); side: the one to show
 *                                                now, or null; always: both side cameras kept ready while driving
 *   cam.release() -> promise                     the app stops: the camera given back
 *   cam.status()  -> { phase, view, way, attached, tookMs, icam, xview }
 *   phase: idle | ready | kept | starting | asking | on | parking | crash | other | refused | none (no camera service)
 *
 * The camera unit's state is { application, mode, perspective }. In the drive-recorder application (DR_ACTIVE, or
 * DR_STANDBY) it gives single cameras at any speed: perspective 3 the left side, 4 the right side, 6 both in turn.
 * Two ways to ask, on different cars one or the other works (both services, the numbers and the timing: read from cars by
 * others, see NOTICE): ICAM2Proxy.changeState as an attached client, and XView3D.changePerspective. The way that worked
 * is remembered.
 *
 * The rules:
 *  - nothing is asked before a state was read, nor over a parking view, a crash recording or another app's view;
 *  - an ask may be dropped (the unit is still starting): asked again every askEveryMs, askTries times, then the other way,
 *    then a pause of refusedMs;
 *  - a client may have stopped counting without a word (seen on a G05: attached as the parking view came on, its asks did
 *    nothing for 39 s, and a new client's the first one did): after askAnew asks in vain, and after a parking view or a crash
 *    recording, the client is let go and attached anew;
 *  - the last view stays for keepMs after the picture went (the next signal is quicker), then the state from before the
 *    first ask is asked back; parked (ready false for parkedMs) or stopped: given back and the client detached;
 *  - what this app asked is kept in the memo: after a crash the view and the client left over are known as its own and
 *    given back.
 */
const APPS = { OFF: 0, TOPREARVIEW: 1, SIDEVIEW: 2, RFK: 3, OFFROAD: 20, DR_STANDBY: 50, DR_ACTIVE: 51, DR_CRASH: 52, REMOTE360: 60, SIGNAL_UNFILLED: 255 };
const MODES = { MODE_MOSAIK: 50 };
const NO_VALUE = 255, MOSAIC = 50;
const VIEW = { left: 3, right: 4 }, BOTH = 6;
const REST = { app: APPS.OFF, mode: 0, view: 0 };      // asked back when the state from before is not known (after a crash)
const num = (x, names) => (typeof x === 'number' ? x : names && names[x] !== undefined ? names[x] : /^\d+$/.test(String(x)) ? Number(x) : undefined);

/** A camera state as numbers, { app, mode, view }, from the struct or one level inside it; null when it is none. */
function stateOf(v) {
    if (!v || typeof v !== 'object') return null;
    const s = v.application !== undefined ? v : Object.keys(v).map((k) => v[k]).filter((x) => x && typeof x === 'object' && x.application !== undefined)[0];
    if (!s) return null;
    const app = num(s.application, APPS), view = num(s.perspective);
    if (app === undefined) return null;
    return { app, mode: num(s.mode, MODES), view: view === undefined ? NO_VALUE : view };
}
const isRec = (s) => !!s && (s.app === APPS.DR_ACTIVE || s.app === APPS.DR_STANDBY);
/** Does a state give this side's camera alone or in turn with the other? */
const gives = (s, side) => isRec(s) && (s.view === VIEW[side] || s.view === BOTH);
const textOf = (s) => (s ? s.app + '/' + (s.mode === undefined ? '-' : s.mode) + '/' + s.view : '-');

function createCamera(o) {
    const cfg = o.cfg, svc = o.svc, log = o.log;
    const memo = Object.assign({ way: 'icam', mine: [], cookie: null }, o.memo);
    const S = { icam: null, xview: null };
    let mine = (memo.mine || []).slice();         // the views asked for since the cameras were taken (empty: not taken)
    let before = null, cookie = null, attachAt = -Infinity;
    const calling = { client: false, view: false };   // attach / detach, and a view asked for: one of each at a time
    let way = memo.way === 'xview' ? 'xview' : 'icam', tries = 0, other = false, askedAt = -Infinity, refusedAt = -Infinity;
    let aim = null, aimAt = 0, side = null, sideAt = 0, tookMs = null, wantedAt = -Infinity, readyAt = -Infinity, backAt = 0, readAt = -Infinity;
    let anew = false, anewAt = -Infinity, doubt = false;       // attached anew for this aim; when; the client may not count any more
    let phase = 'idle', stale = memo.cookie === undefined ? null : memo.cookie, over = false;

    const keep = () => { if (o.onMemo) o.onMemo({ way, mine: mine.slice(), cookie }); };
    /** One call at a time; a failed one is only logged (the next tick tries again). */
    const call = (slot, what, p) => {
        calling[slot] = true;
        const done = () => { calling[slot] = false; };
        return Promise.resolve().then(p).then((v) => { done(); return v; }, (e) => { done(); log.warn('camera: ' + what + ': ' + (e && e.message || e)); return undefined; });
    };
    const kind = (s) => {
        if (!s) return 'unknown';
        if (s.app === APPS.SIGNAL_UNFILLED || s.view === NO_VALUE) return 'starting';
        if (s.app === APPS.OFF || s.app === APPS.DR_STANDBY) return 'free';
        if (s.app === APPS.DR_ACTIVE) return mine.indexOf(s.view) >= 0 ? 'free' : 'other';
        return s.app === APPS.DR_CRASH ? 'crash' : 'parking';
    };
    const usable = (w) => kind(S[w]) === 'free' && (w === 'icam' ? cookie !== null && svc.icam.ready() : svc.xview.ready());
    const taken = () => ['parking', 'crash', 'other'].filter((k) => kind(S.icam) === k || kind(S.xview) === k)[0] || null;
    const bmw = () => { const k = taken(); return k === 'parking' || k === 'crash'; };
    const shown = (side) => (side ? gives(S.icam, side) || gives(S.xview, side) : [S.icam, S.xview].some((s) => isRec(s) && s.view === BOTH));

    function attach(now) {
        if (cookie !== null || calling.client || !svc.icam.ready() || now - attachAt < cfg.attachRetryMs) return;
        attachAt = now;
        call('client', 'attach', () => svc.icam.attach()).then((c) => {
            if (c === undefined || c === null) return undefined;
            if (over) return svc.icam.detach(c).catch(() => {});
            cookie = c; doubt = bmw(); log.info('camera: attached'); keep();
            return undefined;
        });
    }
    function send(st) {
        const w = way, c = cookie;
        return call('view', 'asking for ' + textOf(st) + ' (' + w + ')', () => (w === 'icam' ? svc.icam.ask(c, st) : svc.xview.ask(st)));
    }
    function ask(now) {
        if (calling.view || now - askedAt < cfg.askEveryMs) return;
        const w2 = way === 'icam' ? 'xview' : 'icam';
        if (!usable(way) && now - anewAt < cfg.anewMs) { phase = 'asking'; return; }
        if (!usable(way)) {
            // this way is not there (yet): the other one when it is, after a moment for the camera unit to start
            if (usable(w2) && now - aimAt >= cfg.askEveryMs * 2) { way = w2; tries = 0; } else { phase = 'starting'; return; }
        }
        if (way === 'icam' && tries >= cfg.askAnew && !anew) { anew = true; phase = 'asking'; renew(now, 'asked ' + tries + ' times in vain'); return; }
        if (tries >= cfg.askTries) {
            tries = 0;
            if (other || !usable(w2)) {
                other = false; refusedAt = now; phase = 'refused';
                log.warn('camera: view ' + aim + ' not given: icam ' + textOf(S.icam) + ', xview ' + textOf(S.xview));
                return;
            }
            other = true; way = w2;
        }
        if (!mine.length) before = S[way] && { app: S[way].app, mode: S[way].mode, view: S[way].view };
        if (mine.indexOf(aim) < 0) { mine.push(aim); keep(); }
        tries++; askedAt = now; phase = 'asking';
        log.info('camera: view ' + aim + ' asked (' + way + ', ' + tries + ')');
        send({ app: APPS.DR_ACTIVE, mode: MOSAIC, view: aim });
    }
    /** The client let go; the next tick attaches a new one when the camera is in use. */
    function renew(now, why) {
        log.info('camera: attached anew: ' + why);
        doubt = false; anewAt = now; askedAt = attachAt = -Infinity;
        detach();
    }
    /** Not wanted any more: the state from before asked back; still ours after backMs: the client let go. */
    function giveBack(now) {
        if (!S.icam && !S.xview) return;                        // nothing read yet (the view of a crash is not forgotten)
        const ours = [S.icam, S.xview].some((s) => isRec(s) && mine.indexOf(s.view) >= 0);
        if (!ours || taken()) { mine = []; before = null; backAt = 0; keep(); return; }
        if (calling.view) return;
        if (!backAt) {
            backAt = now;
            const to = before || REST;
            if (usable(way)) { log.info('camera: given back (' + textOf(to) + ')'); send(to); return; }
        }
        if (now - backAt >= cfg.backMs) { detach(); mine = []; before = null; backAt = 0; keep(); }
    }
    function detach() {
        if (cookie === null) return Promise.resolve();
        const c = cookie; cookie = null;
        return call('client', 'detach', () => svc.icam.detach(c)).then(() => { log.info('camera: let go'); keep(); });
    }

    return {
        state(which, v) {
            const s = stateOf(v);
            if (!s) return;
            if (textOf(s) !== textOf(S[which])) log.info('camera: ' + which + ' ' + textOf(S[which]) + ' -> ' + textOf(s));
            S[which] = s;
            if (cookie !== null && bmw()) doubt = true;
        },
        tick(want, now) {
            if (over) return phase;
            if (stale !== null && !calling.client && svc.icam.ready()) {        // a client left over from a crash of this app
                const c = stale;
                stale = null;
                call('client', 'letting go a client left over', () => svc.icam.detach(c)).then(keep);
            }
            const inUse = !!want.ready || !!want.side;
            if (inUse) readyAt = now;
            const next = want.side ? (want.always ? BOTH : VIEW[want.side]) : want.always && want.ready ? BOTH : null;
            if (next !== aim) { aim = next; aimAt = now; tries = 0; other = false; anew = false; refusedAt = -Infinity; askedAt = -Infinity; }
            if ((want.side || null) !== side) { side = want.side || null; sideAt = now; tookMs = null; }
            if (doubt && cookie !== null && !calling.client && !calling.view && !bmw()) renew(now, 'a BMW view was on');
            if (inUse) attach(now);
            if ((aim !== null || mine.length) && now - readAt >= (phase === 'asking' ? cfg.askEveryMs / 2 : cfg.stateEveryMs)) { readAt = now; svc.read(); }

            if (aim === null) {
                if (!inUse && now - readyAt >= cfg.parkedMs) {
                    if (mine.length) giveBack(now); else if (!calling.client) detach();
                } else if (mine.length && now - wantedAt >= cfg.keepMs) giveBack(now);
                phase = mine.length ? 'kept' : cookie !== null || usable('xview') ? 'ready' : 'idle';
                return phase;
            }
            wantedAt = now; backAt = 0;
            const by = taken();
            if (by === 'parking' || by === 'crash') { phase = by; tries = 0; }          // also while the other service still says ours
            else if (shown(want.side)) {
                if (tookMs === null) {
                    tookMs = now - sideAt;
                    log.info('camera: ' + (side || 'both sides') + ' on after ' + tookMs + ' ms (' + (mine.length ? way : 'another app\'s view') + ')');
                    if (mine.length && memo.way !== way) { memo.way = way; keep(); }
                }
                tries = 0; other = false; anew = false; phase = 'on';
            } else if (by) { phase = by; tries = 0; }
            else if (!svc.icam.ready() && !svc.xview.ready()) phase = 'none';
            else if (!S.icam && !S.xview) phase = 'starting';
            else if (now - refusedAt < cfg.refusedMs) phase = 'refused';
            else ask(now);
            return phase;
        },
        /**
         * The app stops: what it asked for put back (as it was before) and the client detached, both calls out at once:
         * the platform gives 200 ms. An answer that does not come in time leaves the memo: the next start cleans up.
         */
        release() {
            const ours = [S.icam, S.xview].some((s) => isRec(s) && mine.indexOf(s.view) >= 0);
            over = true; aim = null;
            const back = ours && !taken() && usable(way) ? send(before || REST) : Promise.resolve(true);
            return Promise.all([back, detach()]).then((r) => { if (r[0] !== undefined) { mine = []; before = null; } keep(); });
        },
        status() {
            const s = isRec(S.icam) ? S.icam : isRec(S.xview) ? S.xview : S.icam || S.xview;
            return { phase, view: s ? s.view : null, way, attached: cookie !== null, tookMs, icam: textOf(S.icam), xview: textOf(S.xview) };
        },
    };
}

module.exports = { createCamera, stateOf, APPS, MODES, VIEW, BOTH };
