'use strict';
/**
 * needlepath.js - where the needle is between the car's rpm readings (about 9 a second).
 *
 * Until 0.18.2 the needle glided in a straight line to each reading over the time to the next one: always
 * a reading behind the engine, and its speed jumped at every reading. Here it follows where the revs are
 * heading: the last reading carried on at the revs' own rate, tracked by a critically damped spring that
 * is given that rate too. So on a steady pull it is level with the readings instead of behind them, and
 * its speed never jumps.
 *
 * What keeps it honest (it must not show revs the engine never reached for longer than a moment):
 *   - HOLD x the usual time after a reading (a late one, or none: the car sends nothing while the revs
 *     stay the same) the needle eases back to the reading itself;
 *   - it does not carry on past the redline (top) unless a reading has;
 *   - it is never more than MAX_AHEAD rpm past the last reading;
 *   - revs that turn round, or jump (a shift), are not carried on: the needle goes to the reading;
 *   - a rate under CALM rpm/s (idle, cruising) is not carried on, so the needle does not hunt.
 */
const W = 20, W_FAST = 28;    // the spring's stiffness (1/s): higher is quicker, lower is softer (setting needleResponse)
const W_JUMP = 75;            // for JUMP_FOR ms after a jump: a shift is shown at once
const JUMP = 800, JUMP_FOR = 160;
const LEAD = 20;              // ms: a reading's age by the time it is on the glass (the bus, the app, a frame)
const TURN = 0.5;
const HOLD = 1.15;
const MAX_AHEAD = 350;
const EASE = 120;             // ms: no reading for longer than HOLD: the carry-on goes back to nothing over this
const CALM = 120, FULL = 500; // rpm/s: no carry-on below CALM, all of it from FULL, blended between
const STEP = 4;               // ms: the spring's own time step, whatever the frames' timing

class NeedlePath {
    constructor(top) { this.top = top || Infinity; this.setFast(false); this.reset(0); }

    /** The setting needleResponse: fast (closer to the engine, livelier) or smooth. */
    setFast(on) { this.fast = !!on; this.w = on ? W_FAST : W; }

    reset(rpm) {
        this.p = rpm; this.u = 0; this.t = null;             // shown rpm, its speed (rpm/s), at time t
        this.r = null; this.at = 0; this.rate = 0; this.raw = 0; this.every = 111; this.jumpAt = -1e9;
    }

    /** A new rpm from the car at `now` (ms); every: the usual time between them (ms). */
    reading(rpm, every, now) {
        if (!isFinite(rpm)) return;
        this.every = Math.max(20, Math.min(400, every || 111));
        if (this.r === null) { this.r = rpm; this.at = now; if (this.t === null) { this.p = rpm; this.t = now; } return; }
        const d = rpm - this.r;
        // the time it took: never less than half the usual (two readings delivered together are not a leap)
        const dt = Math.max(this.every * 0.5, now - this.at);
        const raw = d / dt * 1000;
        if (Math.abs(d) >= JUMP) { this.jumpAt = now; this.rate = 0; this.raw = 0; }
        else if (dt > 1000) { this.rate = 0; this.raw = 0; }
        else {
            // smooth: turning round is not carried on until the next reading agrees; else half the old rate, half the
            // new. fast: the newest reading's rate as it is, half of it when turning round
            const turn = raw * this.raw < 0;
            this.rate = this.fast ? (turn ? raw * TURN : raw) : turn ? 0 : this.raw === 0 ? raw * 0.5 : (raw + this.rate) / 2;
            this.raw = raw;
        }
        this.r = rpm; this.at = now;
    }

    /** Where the revs should be at `now`, and how fast they are moving: [rpm, rpm/s]. */
    aim(now) {
        const a = Math.abs(this.rate), k = a <= CALM ? 0 : a >= FULL ? 1 : (a - CALM) / (FULL - CALM);
        const v = this.rate * k, age = now - this.at, most = this.every * HOLD;
        const over = Math.max(0, age - most);
        const ahead = v * (Math.min(Math.max(0, age), most) + LEAD) / 1000 * Math.exp(-over / EASE);
        // eased towards MAX_AHEAD, never past it (a hard stop there would jerk the needle)
        const q = Math.tanh(ahead / MAX_AHEAD);
        const g = this.r + MAX_AHEAD * q, top = Math.max(this.top, this.r);
        return g > top ? [top, 0] : [Math.max(0, g), over ? 0 : v * (1 - q * q)];
    }

    /** The rpm to show at `now`. */
    step(now) {
        if (this.r === null) return this.p;
        if (this.t === null || now - this.t > 500 || now < this.t) { this.p = this.aim(now)[0]; this.u = 0; this.t = now; return this.p; }
        while (this.t < now) {
            const h = Math.min(STEP, now - this.t), s = h / 1000;
            this.t += h;
            const [g, v] = this.aim(this.t), w = this.t - this.jumpAt < JUMP_FOR ? W_JUMP : this.w;
            // implicit in the speed: stable at any step
            this.u = (this.u + s * (w * w * (g - this.p) + 2 * w * v)) / (1 + 2 * w * s + w * w * s * s);
            this.p += this.u * s;
        }
        if (this.p < 0) { this.p = 0; this.u = 0; }
        return this.p;
    }
}

module.exports = { NeedlePath, JUMP, MAX_AHEAD };
