'use strict';
/**
 * drivers.js - the camera switched on or off by each BMW driver profile for itself (the setting "Driver profiles"). Node 8, no
 * dependencies, never throws.
 *
 *   const d = createDrivers({ file, log, guestAfterMs });
 *   d.seen(v, t) -> true when another profile counts now     v: a value of personalization.SessionManager; t: the time, ms
 *   d.settle(t) -> the same, asked now and then: the guest counts only after a while
 *   d.choice(now) -> true | false                        the switch of the one signed in; now: as it stands in the menu
 *   d.switched(on)                                       the one signed in switched it
 *   d.who() -> its id, or null
 *
 * The first profile there ever is keeps the switch as it stands; for any other one the camera is off until it switches it on. The
 * guest is a profile like the others.
 *
 * Until the car has said who is signed in (1 to 3 s on a G05) the one of last time counts. It also does while the guest is signed
 * in only for a moment: a G05 starts with the guest on many days and signs the driver in 5 to 190 s later, so after a driver the
 * guest counts only once it has been signed in for guestAfterMs.
 */
const fs = require('fs');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:@+={}-]{0,127}$/;

/** The profile's id: the value itself, or its currentUserAccountReference; null when there is none. */
function idOf(v) {
    const id = v && typeof v === 'object' ? v.currentUserAccountReference : v;
    return typeof id === 'string' && ID.test(id) ? id : null;
}

const isGuest = (id) => /\.guest$/i.test(id || '');

function createDrivers(o) {
    let cur = null, last = null, signed = null, since = 0;       // who counts, and did last time; who the car says, since when
    const on = new Map();
    try {
        const f = o.file && fs.existsSync(o.file) ? JSON.parse(fs.readFileSync(o.file, 'utf8')) : null;
        last = idOf(f && f.last);
        Object.keys((f && f.on) || {}).forEach((id) => { if (idOf(id) && typeof f.on[id] === 'boolean') on.set(id, f.on[id]); });
    } catch (e) { o.log.warn('drivers.json not read: ' + e.message); }
    const save = () => {
        if (!o.file) return;
        const s = { last, on: {} };
        on.forEach((x, id) => { s.on[id] = x; });
        try { fs.writeFileSync(o.file + '.tmp', JSON.stringify(s)); fs.renameSync(o.file + '.tmp', o.file); } catch (e) { o.log.warn('drivers.json not saved: ' + e.message); }
    };
    const who = () => cur || last;
    const keep = (id, x) => { if (on.get(id) !== x) { on.set(id, x); save(); } };
    function settle(t) {
        if (!signed || signed === cur) return false;
        if (isGuest(signed) && who() && !isGuest(who()) && t - since < (o.guestAfterMs || 0)) return false;
        cur = signed;
        if (last !== cur) { last = cur; save(); }
        return true;
    }
    return {
        who, settle,
        seen(v, t) {
            const id = idOf(v);
            if (!id || id === signed) return false;
            signed = id; since = t;
            return settle(t);
        },
        choice(now) {
            const id = who();
            if (!id) return !!now;
            if (!on.size) keep(id, !!now);
            return on.get(id) === true;
        },
        switched(x) { if (who()) keep(who(), !!x); },
    };
}

module.exports = { createDrivers, idOf };
