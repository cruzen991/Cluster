'use strict';
/**
 * rpmsource.js - which engine-speed signal drives the needle.
 *
 * The head unit has the engine speed in two places:
 *   cds  CDS.statusEngineSpeed2 (via kit/runtime/car.js), already in rpm; about 9 a second on the car;
 *   bds  BasicDataSet.statusEngineSpeed, raw, its scaling not documented; its rate unknown.
 *   dme  read from the engine unit over the direct link (dmerpm.js, a setting, off by default), in rpm.
 * dme drives the needle while it comes at least 1/FASTER times as often as the others and says the same as cds:
 * AGREE_N pairs in a row before it is first taken, and it is dropped after DIFFER_N that differ.
 * Of cds and bds, whichever comes more often is the better needle, but only once bds is known to say the same thing:
 * its scale is learned by pairing it with a fresh cds reading (it must agree, at one scale, MATCHES
 * times, and disagree rarely). It is taken once it comes at least 1/FASTER times as often as cds,
 * and kept until it is no longer clearly faster (KEEP) or is late: two rates near the line do not
 * flip the needle from one source to the other (if one lags, each flip would step it back).
 * Each new reading of the source in use goes to onReading(rpm, every).
 */
const SCALES = [0.25, 0.125, 0.5, 1];
const AGREE_N = 8, DIFFER_N = 6, NEAR_RPM = 250, NEAR = 0.12;
const MATCHES = 15, AGREE = 0.06, FASTER = 0.8, KEEP = 0.95, FRESH_MS = 150;

class RpmSource {
    constructor(onReading) {
        this.onReading = onReading;
        this.src = { cds: this._blank(), bds: this._blank(), dme: this._blank() };
        this.same = 0; this.differ = 0; this.dmeOk = false;
        this.scale = null;                            // bds's scale, once learned
        this.votes = SCALES.map(() => 0); this.misses = 0;
        this.using = 'cds';
    }
    _blank() { return { at: 0, every: 0, last: null, n: 0 }; }

    /** A value from source k ('cds': rpm; 'bds': raw). */
    feed(k, v, now) {
        if (typeof v !== 'number' || !(v >= 0) || v === 65535) return;
        const s = this.src[k];
        if (k === 'bds') {
            this._learn(v, now);
            if (this.scale === null) { this._rate(s, v, now); return; }
            v *= this.scale;
        }
        if (k === 'cds') this._pair(v, now);
        if (v === s.last) { if (k === 'dme') s.at = now; return; }        // a repeat: nothing new
        this._rate(s, v, now);
        this._choose(now);
        if (k === this.using) this.onReading(v, s.every || 111);
    }

    _rate(s, v, now) {
        if (s.at && now - s.at < 1000) s.every = s.every ? s.every + ((now - s.at) - s.every) * 0.2 : now - s.at;
        s.at = now; s.last = v; s.n++;
    }

    _learn(raw, now) {
        if (this.scale !== null) return;
        const c = this.src.cds;
        if (!c.at || now - c.at > FRESH_MS || !(c.last > 900)) return;
        const k = SCALES.findIndex((f) => Math.abs(raw * f - c.last) / c.last < AGREE);
        if (k < 0) { this.misses++; return; }
        this.votes[k]++;
        if (this.votes[k] >= MATCHES && this.misses <= this.votes[k] / 4) this.scale = SCALES[k];
    }

    /** A new cds reading beside the freshest dme one: do they say the same? (a shift moves far between the two) */
    _pair(rpm, now) {
        const d = this.src.dme;
        if (d.last === null || now - d.at > FRESH_MS) return;
        if (Math.abs(d.last - rpm) <= Math.max(NEAR_RPM, rpm * NEAR)) { this.differ = 0; if (++this.same >= AGREE_N) this.dmeOk = true; }
        else { this.same = 0; if (++this.differ >= DIFFER_N) this.dmeOk = false; }
    }

    _choose(now) {
        const c = this.src.cds, b = this.src.bds;
        const line = this.using === 'bds' ? KEEP : FASTER;
        const bOk = this.scale !== null && b.every > 0 && now - b.at < b.every * 3 &&
            (!c.every || now - c.at > c.every * 3 || b.every <= c.every * line);
        this.using = bOk ? 'bds' : 'cds';
        const d = this.src.dme, u = this.src[this.using];
        if (this.dmeOk && d.every > 0 && now - d.at < Math.max(120, d.every * 3) && (!u.every || now - u.at > u.every * 3 || d.every <= u.every * FASTER)) this.using = 'dme';
    }

    /** For the app's screen: e.g. "9/s CDS (basic data 4/s, scale 0.25)". */
    describe(now) {
        const r = (s) => (s.every && now - s.at < 2000 ? Math.round(1000 / s.every) : 0);
        const b = this.src.bds;
        if (this.using === 'dme') return r(this.src.dme) + '/s direct link, CDS ' + r(this.src.cds) + '/s';
        const other = this.using === 'cds' ? (b.n ? ', basic data ' + r(b) + '/s' + (this.scale === null ? ', checking it' : '') : '') : ', CDS ' + r(this.src.cds) + '/s';
        return r(this.src[this.using]) + '/s ' + (this.using === 'cds' ? 'CDS' : 'basic data') + other;
    }
}

module.exports = { RpmSource, SCALES, MATCHES };
