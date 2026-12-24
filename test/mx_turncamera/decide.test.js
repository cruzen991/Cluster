'use strict';
const assert = require('assert');
const path = require('path');
const R = require('../../tools/kitpath');
const A = path.join(R, 'apps', 'mx_turncamera');
const { createDecider } = require(path.join(A, 'decide'));
const { turnOf, rawOf } = require(path.join(A, 'turn'));
const { createView } = require(path.join(A, 'view'));
const cfg = require(path.join(A, 'config'));
const fs = require('fs'), os = require('os');

const at = (x) => Object.assign({ active: true, turn: null, stage: 'D', speed: 50, minSpeed: 0, holdMs: 2000 }, x);
const brief = (r) => r.side + ' ' + r.why;

module.exports = [
    ['turn signal: every name and number of the car\'s, inside a struct too, and what is none', () => {
        const N = 'activeFunctionIndicateDirection', side = { left: 'LINKS', right: 'RECHTS' };
        // pushed all the way, a tap, the assistant's own
        [['DAUERBLINKEN', 7, 8], ['TIPPBLINKEN', 9, 10], ['FAS_RICHTUNGSBLINKEN_LOWPRIO', 18, 19], ['FAS_RICHTUNGSBLINKEN_MIDPRIO', 20, 21], ['FAS_RICHTUNGSBLINKEN_HIGHPRIO', 22, 23]].forEach((k) =>
            ['left', 'right'].forEach((s, i) => {
                assert.strictEqual(turnOf({ [N]: k[0] + '_' + side[s] }), s, k[0] + ' ' + s);
                assert.strictEqual(turnOf({ [N]: k[1 + i] }), s, String(k[1 + i]));
            }));
        ['WARNBLINKEN_MANUELL', 'CRASH_BLINKEN', 'AUFFAHRWARNBLINKEN', 'WARNBLINKEN_NACH_GEFAHRENBREMSUNG', 'FAS_WARNBLINKEN_AUSPRAEGUNG_1', 'FAS_WARNBLINKEN_AUSPRAEGUNG_3',
            1, 6, 12, 13, 16, 24, 25].forEach((v) => assert.strictEqual(turnOf({ [N]: v }), 'both', String(v)));
        ['BLINKEN_AUS', 'KEINE_FUNKTION', 0].forEach((v) => assert.strictEqual(turnOf({ [N]: v }), null, String(v)));
        assert.strictEqual(turnOf({ [N]: 'PARKLICHT_LINKS' }), null, 'a parking light is no signal');
        assert.strictEqual(turnOf({ statusFunctionsIndicators: { [N]: 8 } }), 'right');
        [null, undefined, {}, { x: 1 }, 'x', 99].forEach((v) => assert.strictEqual(turnOf(v), null));
        assert.strictEqual(rawOf({}), undefined);
    }],
    ['a signal shows its side, held a moment after it; the other side at once', () => {
        const d = createDecider(cfg);
        assert.strictEqual(brief(d.step(at(), 0)), 'null idle');
        assert.strictEqual(brief(d.step(at({ turn: 'left' }), 100)), 'left turn');
        assert.strictEqual(brief(d.step(at(), 1500)), 'left hold');
        assert.strictEqual(brief(d.step(at({ turn: 'right' }), 1600)), 'right turn');
        assert.strictEqual(brief(d.step(at(), 3500)), 'right hold');
        assert.strictEqual(brief(d.step(at(), 3700)), 'null idle');
        assert.strictEqual(brief(d.step(at({ holdMs: 0, turn: 'left' }), 4000)), 'left turn');
        assert.strictEqual(brief(d.step(at({ holdMs: 0 }), 4001)), 'null idle');
    }],
    ['hazard lights, leaving D, switched off: gone at once, also when only held', () => {
        ['both hazard', 'R reverse', 'P gear', 'N gear', 'off off'].forEach((x) => {
            const d = createDecider(cfg), k = x.split(' ');
            d.step(at({ turn: 'left' }), 0);
            const i = k[0] === 'both' ? { turn: 'both' } : /^[PRN]$/.test(k[0]) ? { stage: k[0], turn: 'left' } : { active: false, turn: 'left' };
            assert.strictEqual(brief(d.step(at(i), 100)), 'null ' + k[1]);
            assert.strictEqual(brief(d.step(at(), 200)), 'null idle', 'not held on after ' + x);
        });
    }],
    ['only in D: nothing in P, N, R or before the car told its gear; D selected with the signal on shows at once', () => {
        const d = createDecider(cfg);
        [['P', 'gear'], ['N', 'gear'], ['R', 'reverse'], [undefined, 'gear']].forEach((g, i) => {
            assert.strictEqual(brief(d.step(at({ stage: g[0], speed: 0, turn: 'left' }), i * 100)), 'null ' + g[1]);
            assert.strictEqual(brief(d.step(at({ stage: g[0], speed: 40, turn: 'right' }), i * 100 + 50)), 'null ' + g[1], 'nor rolling');
        });
        assert.strictEqual(brief(d.step(at({ speed: 0, turn: 'left' }), 500)), 'left turn', 'standing in D');
        assert.strictEqual(brief(d.step(at({ stage: 'P', speed: 0 }), 600)), 'null gear');
        assert.strictEqual(brief(d.step(at({ speed: 0 }), 700)), 'null idle', 'not held on over P');
        // a speed the car does not send stops nothing
        assert.strictEqual(brief(createDecider(cfg).step(at({ speed: undefined, turn: 'right', minSpeed: 30 }), 0)), 'right turn');
    }],
    ['the stalk pushed all the way: the picture for as long as the signal flashes, then the moment after it, as after a tap', () => {
        const N = 'activeFunctionIndicateDirection', flash = (v) => turnOf({ [N]: v });
        [['DAUERBLINKEN_LINKS', 'left'], ['DAUERBLINKEN_RECHTS', 'right'], [7, 'left'], [8, 'right'], ['TIPPBLINKEN_LINKS', 'left'], [10, 'right'],
            ['FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS', 'left'], [23, 'right']].forEach((c) => {
            const d = createDecider(cfg), side = c[1];
            let t = 0;
            for (; t <= 10 * 60000; t += 200) assert.strictEqual(brief(d.step(at({ turn: flash(c[0]) }), t)), side + ' turn', c[0] + ' after ' + t + ' ms');
            const end = t - 200;
            assert.strictEqual(brief(d.step(at({ turn: flash('BLINKEN_AUS') }), end + 1900)), side + ' hold');
            assert.strictEqual(brief(d.step(at({ turn: flash(0) }), end + 2100)), 'null idle');
        });
        // a tap that is pushed on, and a steady signal that ends as one: one picture without a break, also with nothing held on
        const d = createDecider(cfg);
        ['TIPPBLINKEN_LINKS', 'DAUERBLINKEN_LINKS', 'DAUERBLINKEN_LINKS', 'TIPPBLINKEN_LINKS'].forEach((v, i) =>
            assert.strictEqual(brief(d.step(at({ turn: flash(v), holdMs: 0 }), i * 400)), 'left turn', v));
        assert.strictEqual(brief(d.step(at({ turn: flash('BLINKEN_AUS'), holdMs: 0 }), 1600)), 'null idle');
    }],
    ['the lowest speed counts until the picture is there: who brakes for the turn keeps it until the signal is over', () => {
        const d = createDecider(cfg);
        let t = 0;
        const s = (speed, turn) => brief(d.step(at({ speed, turn: turn === undefined ? 'left' : turn, minSpeed: 30 }), t += 100));
        assert.strictEqual(s(29), 'null slow');
        assert.strictEqual(s(undefined), 'left turn', 'a speed that is not known stops nothing');
        assert.strictEqual(s(0, null), 'left hold');
        t += 5000;
        assert.strictEqual(s(0, null), 'null idle');
        assert.strictEqual(s(12), 'null slow');
        assert.strictEqual(s(30), 'left turn', 'fast enough while it still flashes');
        [28, 15, 3, 0, 0, 8].forEach((v) => assert.strictEqual(s(v), 'left turn', v + ' km/h'));
        assert.strictEqual(s(8, null), 'left hold');
        assert.strictEqual(s(8), 'left turn', 'the same signal again while it is held on');
        assert.strictEqual(s(8, 'right'), 'null slow', 'the other side is another signal');
        assert.strictEqual(s(8), 'null slow', 'and so is this one now');
        assert.strictEqual(s(50), 'left turn');
        assert.strictEqual(s(10, 'both'), 'null hazard');
        assert.strictEqual(s(10), 'null slow', 'after the hazard lights it starts anew');
        s(50); d.step(at({ speed: 10, stage: 'R', turn: 'left', minSpeed: 30 }), t += 100);
        assert.strictEqual(s(10), 'null slow', 'and after R');
    }],
    ['the test: standing still only, ends by itself, by a second press, by a real signal and by R', () => {
        const d = createDecider(cfg), still = { stage: 'P', speed: 0 };
        d.test('right', 0);
        let r = d.step(at(still), 10);
        assert.deepStrictEqual([r.side, r.why, r.test], ['right', 'test', true]);
        assert.strictEqual(brief(d.step(at(still), cfg.testMs + 1)), 'null gear');
        d.test('left', 0);
        assert.strictEqual(d.test('left', 5), null);
        assert.strictEqual(brief(d.step(at(still), 10)), 'null gear');
        d.test('left', 0); d.test('right', 5);
        assert.strictEqual(brief(d.step(at(still), 10)), 'right test');
        assert.strictEqual(brief(d.step(at(Object.assign({ turn: 'left' }, still)), 15)), 'right test', 'a signal in P shows nothing itself');
        assert.strictEqual(brief(d.step(at({ stage: 'D', speed: 3, turn: 'left' }), 20)), 'left turn');
        assert.strictEqual(brief(d.step(at(still), 3000)), 'null gear');
        d.test('left', 0);
        assert.strictEqual(brief(d.step(at({ stage: 'D', speed: 12 }), 10)), 'null idle', 'driving off ends it');
        d.test('left', 0);
        assert.strictEqual(brief(d.step(at({ stage: 'R', speed: 0 }), 10)), 'null reverse');
        assert.strictEqual(brief(d.step(at(still), 20)), 'null gear');
        d.test('left', 0);
        r = d.step(at({ active: false, stage: 'P', speed: 0 }), 10);
        assert.strictEqual(brief(r), 'left test', 'works while switched off');
    }],
    ['the picture\'s place: the whole map, its sizes as the video layer takes them', () => {
        const m = cfg.map;
        assert.deepStrictEqual([m.w, m.h], [1088, 480]);
        assert.strictEqual(m.w % 4, 0); assert.strictEqual(m.h % 2, 0);
    }],
    ['the cut: steps, their ends, kept over a restart; a broken file is the defaults', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turncamera-')), file = path.join(dir, 'view.json'), log = { warn() {} };
        const v = createView({ file, log });
        assert.deepStrictEqual(v.get(), { zoom: 100, across: 0, down: 50 });
        assert.strictEqual(v.step('zoom', -1), false);
        for (let i = 0; i < 40; i++) v.step('zoom', 1);
        v.step('across', 1);
        assert.deepStrictEqual(createView({ file, log }).get(), { zoom: 250, across: 5, down: 50 });
        assert.strictEqual(v.step('nonsense', 1), false);
        v.reset();
        assert.deepStrictEqual(createView({ file, log }).get(), { zoom: 100, across: 0, down: 50 });
        fs.writeFileSync(file, '{"zoom": "x", "across": 900');
        assert.deepStrictEqual(createView({ file, log }).get(), { zoom: 100, across: 0, down: 50 });
        fs.writeFileSync(file, '{"zoom": 9000, "across": null}');
        assert.deepStrictEqual(createView({ file, log }).get(), { zoom: 250, across: 0, down: 50 });
    }],
];
