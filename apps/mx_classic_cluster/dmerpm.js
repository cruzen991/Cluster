'use strict';
/**
 * dmerpm.js - the engine speed read from the engine unit (DME, 0x12) over the direct link (direct.js), for more
 * readings a second than the car sends by itself (about 9). Setting "Direct engine link (beta)", off by default.
 *
 * Only reading (22 F40C, else OBD 01 0C), through kit/readonly-diag.js like every other request of this app, one at a
 * time and at most 1000 / POLL_MS a second, and only while running() says the engine runs: with it off the connection
 * is closed at once, so it is never there beside a flash tool (MHD, BimmerCode: the same gateway) or in a parked car.
 * Its readings go to onRpm; whether they drive the needle is rpmsource.js's to say (they must agree with the car's own).
 *
 *   const d = new DmeRpm({ log, reader, direct, running, onRpm });   d.set(on);   d.state()
 */
const POLL_MS = 40, LOOK_MS = 500, FAILS = 5, REST_MS = 60000, READ_MS = 400;
const RPM = { bytes: 2, at: 0, factor: 0.25, offset: 0, min: 0, max: 9000, timeoutMs: READ_MS };
const CANDIDATES = [Object.assign({ did: 'F40C' }, RPM), Object.assign({ obd: '0C' }, RPM)];

class DmeRpm {
    constructor(o) {
        Object.assign(this, { log: o.log, reader: o.reader, direct: o.direct, running: o.running, onRpm: o.onRpm });
        this.on = false; this.timer = null; this.fails = 0; this.restUntil = 0; this.busy = false;
    }

    set(on) {
        if (this.on === !!on) return;
        this.on = !!on; this.fails = 0; this.restUntil = 0;
        clearTimeout(this.timer);
        if (this.on) this._next(0); else this.direct.stop();
    }

    _next(ms) { clearTimeout(this.timer); if (this.on) { this.timer = setTimeout(() => this._step(), ms); if (this.timer.unref) this.timer.unref(); } }

    async _step() {
        if (this.busy) return;                      // the read under way goes on to the next one itself
        if (!this.running()) { this.direct.stop(); this._next(LOOK_MS); return; }
        if (Date.now() < this.restUntil) { this._next(LOOK_MS); return; }
        this.direct.start();                        // nothing if it is started already
        if (!this.direct.ready) { this._next(LOOK_MS); return; }
        const t0 = Date.now();
        let v = null;
        this.busy = true;
        try { v = await this.reader.value('rpm', CANDIDATES); } catch (e) { /* counted below */ }
        this.busy = false;
        if (!this.on) return;
        if (v !== null) { this.fails = 0; if (this.running()) this.onRpm(v); }
        else if (++this.fails >= FAILS) {
            this.fails = 0; this.restUntil = Date.now() + REST_MS;
            this.log.info('direct link: the engine unit gives no engine speed over it, tried again in a minute');
            this.direct.stop();
        }
        this._next(Math.max(5, POLL_MS - (Date.now() - t0)));
    }

    /** For the app's screen. */
    state() {
        if (!this.on) return '';
        if (!this.running()) return 'waiting for the engine';
        if (Date.now() < this.restUntil) return 'no engine speed over it';
        return this.direct.ready ? 'connected' : this.direct.state === 'off' || this.direct.trying ? 'testing' : 'not used: ' + this.direct.state;
    }
}

module.exports = { DmeRpm, CANDIDATES, POLL_MS };
