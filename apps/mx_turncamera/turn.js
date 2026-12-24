'use strict';
/**
 * turn.js - the turn signal, from the body controller: de.bmw.body.Light, StatusFunctionsIndicators,
 * activeFunctionIndicateDirection. Sent as a name or as its number. The stalk pushed all the way (DAUERBLINKEN: it flashes until
 * it is switched off), a short tap (TIPPBLINKEN: three flashes) and the assistant's own lane-change signal
 * (FAS_RICHTUNGSBLINKEN) all count alike. Node 8, no dependencies.
 *
 *   turnOf(v) -> 'left' | 'right' | 'both' (hazard lights, crash) | null (off, or a value not known here)
 *   rawOf(v)  -> the name or number the car sent (undefined: none)
 */
const FIELD = 'activeFunctionIndicateDirection';
const NUMBERS = { 1: 'both', 6: 'both', 7: 'left', 8: 'right', 9: 'left', 10: 'right', 12: 'both', 13: 'both', 16: 'both',
    18: 'left', 19: 'right', 20: 'left', 21: 'right', 22: 'left', 23: 'right', 24: 'both', 25: 'both' };

function rawOf(v) {
    if (v === null || v === undefined) return undefined;
    if (typeof v !== 'object') return v;
    if (v[FIELD] !== undefined) return v[FIELD];
    // the value inside the broadcast's own struct
    const k = Object.keys(v).filter((x) => v[x] && typeof v[x] === 'object' && v[x][FIELD] !== undefined)[0];
    return k === undefined ? undefined : v[k][FIELD];
}

function turnOf(v) {
    const x = rawOf(v);
    if (typeof x === 'number') return NUMBERS[x] || null;
    if (typeof x !== 'string') return null;
    const s = x.toUpperCase();
    // only a name with BLINKEN is a turn signal (the enum has parking lights by side as well)
    if (s.indexOf('BLINKEN') < 0) return null;
    if (/(WARN|CRASH)/.test(s)) return 'both';
    return /LINKS$/.test(s) ? 'left' : /RECHTS$/.test(s) ? 'right' : null;
}

module.exports = { turnOf, rawOf };
