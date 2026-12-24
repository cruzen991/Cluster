'use strict';
/**
 * decide.js - which side's camera to show now, or none. Node 8, no dependencies, no clock of its own.
 *
 *   const d = createDecider(cfg);
 *   d.step({ active, turn, stage, speed, minSpeed, holdMs }, now) -> { side: 'left' | 'right' | null, why, test }
 *   d.test('left' | 'right' | null, now)      the test on the app's page (standing still only); the same side again: off
 *
 * why: turn | hold | test | idle | off (switched off) | gear (not in D) | hazard | reverse | slow
 *
 * A signal of any length: after a short tap (three flashes) the picture is held on for holdMs, and with the stalk pushed all
 * the way it stays for as long as the signal flashes, however long that is. The lowest speed counts only until the picture is
 * there: whoever brakes for the turn keeps it until the signal is over.
 *
 * Only in D (S and the manual gears are sent as D), standing at a light too. In P, N and R, and before the car has told its
 * gear, a signal shows nothing; a signal that is on when D is selected shows at once. The test works in any gear but R.
 *
 * Leaving D and the hazard lights take the picture away at once, also one that is only held on after the signal. A signal to
 * the other side changes it at once; a signal in D ends the test. A speed the car does not send does not stop the picture.
 */
function createDecider(cfg) {
    let held = null, until = 0, on = false, test = null;
    const none = (why) => { on = false; return { side: null, why, test: false }; };
    const standing = (speed) => typeof speed !== 'number' || speed < cfg.testMaxKmh;
    return {
        test(side, now) {
            test = side && !(test && test.side === side) ? { side, until: now + cfg.testMs } : null;
            return test ? test.side : null;
        },
        step(i, now) {
            if (i.stage === 'R') { held = null; test = null; return none('reverse'); }
            if (test && (now >= test.until || !standing(i.speed) || (i.turn && i.active && i.stage === 'D'))) test = null;
            if (test) { held = null; on = true; return { side: test.side, why: 'test', test: true }; }
            if (!i.active) { held = null; return none('off'); }
            if (i.stage !== 'D') { held = null; return none('gear'); }
            if (i.turn === 'both') { held = null; return none('hazard'); }
            if (i.turn) {
                const there = on && held === i.turn;
                if (!there && typeof i.speed === 'number' && i.speed < (i.minSpeed || 0)) { held = null; return none('slow'); }
                held = i.turn; until = now + (i.holdMs || 0); on = true;
                return { side: i.turn, why: 'turn', test: false };
            }
            if (held && now < until) return { side: held, why: 'hold', test: false };
            held = null;
            return none('idle');
        },
    };
}

module.exports = { createDecider };
