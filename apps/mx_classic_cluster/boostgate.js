'use strict';
/**
 * boostgate.js - boost as shown: no overboost when the throttle shuts (0.18.2).
 *
 * The car's boost figure (FES displayBoostPressure) is measured before the throttle. When the throttle snaps shut,
 * the air the turbo is still pushing piles up against it, and the figure jumps up for a moment, past the boost
 * the engine actually had, until the recirculation valve opens. That is not boost the engine is getting.
 *
 * The engine's actual torque (FES statusActualValueTorque2, at the crank, negative counted as 0) shows the
 * throttle shutting: it falls to nothing. While it is low (under CLOSED_NM), or falling fast (it lost more than
 * DROP of itself within DROP_MS, the first moments after a lift, before it is low), the boost shown may fall but
 * not rise: the jump is never shown, nor taken as the drive's peak. Once the torque is back, the boost is shown as
 * the car sends it. With no torque (not sent, or older than STALE_MS), the boost is shown as it comes.
 */
const CLOSED_NM = 40, DROP = 0.35, DROP_MS = 300, STALE_MS = 600;

class BoostGate {
    constructor() { this.shown = null; this.tq = []; }

    /** A torque reading (Nm) at now (ms). */
    torque(nm, now) {
        if (typeof nm !== 'number' || !isFinite(nm)) return;
        this.tq.push({ nm, at: now });
        while (this.tq.length > 1 && now - this.tq[0].at > DROP_MS) this.tq.shift();
    }

    /** Is the throttle shut, or shutting, at now? null: the torque is not known. */
    closed(now) {
        const last = this.tq[this.tq.length - 1];
        if (!last || now - last.at > STALE_MS) return null;
        if (last.nm < CLOSED_NM) return true;
        const top = Math.max(...this.tq.filter((t) => now - t.at <= DROP_MS).map((t) => t.nm));
        return top > 0 && (top - last.nm) / top > DROP;
    }

    /** The boost to show (psi, or null) for the car's figure psi at now. */
    show(psi, now) {
        if (psi == null || !isFinite(psi)) { this.shown = null; return null; }
        const shut = this.closed(now);
        this.shown = shut && this.shown != null ? Math.min(psi, this.shown) : psi;
        return this.shown;
    }
}

module.exports = { BoostGate, CLOSED_NM, DROP, DROP_MS, STALE_MS };
