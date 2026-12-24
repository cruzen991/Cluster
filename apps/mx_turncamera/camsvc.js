'use strict';
/**
 * camsvc.js - the camera unit's two services for camera.js, over the kit's signals.js. Node 8, never throws out.
 *
 *   const svc = createService({ signals, log, guard, onState });     onState('icam' | 'xview', value)
 *   svc.icam.ready() / attach() -> cookie / ask(cookie, { app, mode, view }) / detach(cookie)
 *   svc.xview.ready() / ask({ app, mode, view })
 *   svc.read()        both states read now (the unit does not always notify)
 *
 * The binding takes an enum as its name on some cars and only as its number on others: the form that was refused is not
 * used again. The kit sends one call after another, so an unanswered one holds up the next: the waits are short.
 */
const ICAM = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', XVIEW = 'de.bmw.dass.XView3D';
const NAMES = { app: { 0: 'OFF', 50: 'DR_STANDBY', 51: 'DR_ACTIVE' }, mode: { 50: 'MODE_MOSAIK' } };
const WAIT = { clientAttach: 4000, clientDetach: 2000, changeState: 1500, changePerspective: 1500 };

/** The cookie in clientAttach's answer: { cookie }, the struct around it, or the value itself. */
function cookieOf(r) {
    if (r === null || r === undefined) return null;
    if (typeof r !== 'object') return r;
    if (r.cookie !== undefined) return r.cookie;
    const k = Object.keys(r).filter((x) => r[x] && typeof r[x] === 'object' && r[x].cookie !== undefined)[0];
    if (k !== undefined) return r[k].cookie;
    const only = Object.keys(r);
    return only.length === 1 && typeof r[only[0]] !== 'object' ? r[only[0]] : null;
}
/** A camera state for a call: names where there are some (names true), else numbers. */
function wire(st, names) {
    const of = (t, v) => (names && NAMES[t][v] !== undefined ? NAMES[t][v] : v);
    return { application: of('app', st.app), mode: of('mode', st.mode === undefined ? 0 : st.mode), perspective: st.view };
}

function createService(o) {
    const proxies = { icam: null, xview: null }, there = { icam: false, xview: false };
    let names = true;
    const open = (which, iface, field) => {
        const on = {};
        on[field] = o.guard('camera state ' + which, (v) => { there[which] = true; o.onState(which, v); });
        return o.signals.watch(iface, '1', on, o.log).then(o.guard('camera ' + which, (s) => {
            if (s.error) { o.log.warn('camera: ' + which + ': ' + s.error); return; }
            proxies[which] = { s, field };
        }), (e) => o.log.warn('camera: ' + which + ': ' + e));
    };
    const ready = (which) => !!proxies[which] && (there[which] || !!proxies[which].s.available);
    /**
     * The call with names, and once more with numbers when they were refused (then numbers only). Not after an answer that
     * never came: the call may have been taken.
     */
    const call = (which, method, args) => {
        if (!proxies[which] || !proxies[which].s.proxy) return Promise.reject(new Error(which + ' not there'));
        const go = (n) => o.signals.call(proxies[which].s.proxy, method, args(n), WAIT[method]);
        if (!names) return go(false);
        const t0 = Date.now();
        return go(true).catch((e) => {
            if (Date.now() - t0 >= WAIT[method] * 0.9) throw e;
            return go(false).then((r) => { names = false; o.log.info('camera: enums as numbers (' + (e && e.message || e) + ')'); return r; });
        });
    };
    const opened = Promise.all([open('icam', ICAM, 'currentState'), open('xview', XVIEW, 'CurrentState')]);
    return {
        opened,
        icam: {
            ready: () => ready('icam'),
            attach: () => call('icam', 'clientAttach', (n) => ({ type: n ? 'CLIENT_INDIRECT' : 1 })).then((r) => {
                const c = cookieOf(r);
                if (c === null) throw new Error('no cookie in ' + JSON.stringify(r));
                return c;
            }),
            ask: (cookie, st) => call('icam', 'changeState', (n) => ({ cookie, desiredState: wire(st, n) })),
            detach: (cookie) => call('icam', 'clientDetach', () => ({ cookie })),
        },
        xview: {
            ready: () => ready('xview'),
            ask: (st) => call('xview', 'changePerspective', (n) => ({ xView3DState: wire(st, n) })),
        },
        read() {
            ['icam', 'xview'].forEach((which) => {
                const p = proxies[which];
                if (!p || !p.s.proxy || !p.s.proxy.getValue) return;
                setImmediate(() => { try { p.s.proxy.getValue(p.field, 3000).then(o.guard('camera read', (v) => { there[which] = true; o.onState(which, v); }), () => {}); } catch (e) { /* not there */ } });
            });
        },
    };
}

module.exports = { createService, cookieOf, wire };
