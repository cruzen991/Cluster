'use strict';
/* drivers.js: the camera on or off for each driver profile. */
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const R = require('../../tools/kitpath');
const { createDrivers, idOf } = require(path.join(R, 'apps', 'mx_turncamera', 'drivers'));

const log = { warn() {} };
const temp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'turncamera-drivers-')), 'drivers.json');
const A = 'some.UserAccountManager.i01', B = 'some.UserAccountManager.i02', GUEST = 'some.UserAccountManager.guest';

module.exports = [
    ['who is signed in: the value itself or inside its struct; a change only when it is another one', () => {
        const d = createDrivers({ file: null, log });
        assert.strictEqual(d.who(), null);
        assert.ok(d.seen({ currentUserAccountReference: A }, 0));
        assert.ok(!d.seen(A, 0));
        assert.ok(d.seen(B, 0));
        assert.strictEqual(d.who(), B);
        [null, undefined, '', 7, {}, { currentUserAccountReference: '../x' }, { currentUserAccountReference: null }, 'a'.repeat(200)].forEach((v) => assert.ok(!d.seen(v, 0), String(v)));
        assert.strictEqual(d.who(), B);
        assert.strictEqual(idOf(GUEST), GUEST);
    }],
    ['the first profile keeps the switch as it stands, for any other one it is off until that one switches it on', () => {
        [true, false].forEach((now) => {
            const d = createDrivers({ file: null, log });
            d.seen(A, 0);
            assert.strictEqual(d.choice(now), now);
            [B, GUEST].forEach((id) => { d.seen(id, 0); assert.strictEqual(d.choice(now), false, id); });
            d.switched(true);                                   // the guest wants it
            d.seen(B, 0); assert.strictEqual(d.choice(true), false);
            d.seen(GUEST, 0); assert.strictEqual(d.choice(false), true);
            d.switched(false);
            assert.strictEqual(d.choice(true), false);
            d.seen(A, 0); assert.strictEqual(d.choice(!now), now, 'its own, whatever the menu stood at for the others');
        });
    }],
    ['nobody known yet: the switch as it stands, and nothing is kept for nobody', () => {
        const d = createDrivers({ file: null, log });
        assert.strictEqual(d.choice(true), true);
        assert.strictEqual(d.choice(false), false);
        d.switched(false);
        d.seen(A, 0);
        assert.strictEqual(d.choice(true), true);
    }],
    ['kept over a restart; until the car says who is signed in, the one of last time', () => {
        const file = temp(), d = createDrivers({ file, log });
        d.seen(A, 0); d.choice(true); d.seen(B, 0); d.choice(true);
        let e = createDrivers({ file, log });
        assert.strictEqual(e.who(), B);
        assert.strictEqual(e.choice(true), false);
        assert.ok(e.seen(A, 0));
        assert.strictEqual(e.choice(false), true);
        e = createDrivers({ file, log });
        assert.strictEqual(e.who(), A);
        assert.ok(e.seen(A, 0), 'the same one again after a restart is news: its switch is looked up');
    }],
    ['the guest signed in for a moment, as at most starts of a G05: the driver counts all the while, nothing is written', () => {
        const file = temp(), opts = { file, log, guestAfterMs: 20000 }, d = createDrivers(opts);
        d.seen(A, 0); d.choice(true); d.switched(true);
        const was = fs.readFileSync(file, 'utf8');
        // the next start: the guest after 1 s, the driver after 25 s of the app but 18 s of the guest
        let e = createDrivers(opts);
        assert.ok(!e.seen(GUEST, 1000));
        assert.ok(!e.settle(19000));
        assert.deepStrictEqual([e.who(), e.choice(false)], [A, true]);
        assert.ok(e.seen(A, 19500));
        assert.ok(!e.settle(60000), 'no guest any more');
        assert.strictEqual(e.choice(false), true);
        // on the way: the guest for a moment, then the same driver again
        assert.ok(!e.seen(GUEST, 100000)); assert.ok(!e.seen(A, 114000)); assert.ok(!e.settle(200000));
        assert.strictEqual(fs.readFileSync(file, 'utf8'), was);
        // the guest who stays is the one driving
        assert.ok(!e.seen(GUEST, 300000)); assert.ok(!e.settle(319999)); assert.ok(e.settle(320000)); assert.ok(!e.settle(321000));
        assert.deepStrictEqual([e.who(), e.choice(true)], [GUEST, false]);
        // and at once when it was the one of last time, or when nobody else is known; a driver counts at once
        e = createDrivers(opts);
        assert.ok(e.seen(GUEST, 1000)); assert.ok(e.seen(B, 2000));
        assert.strictEqual(e.who(), B);
        assert.ok(createDrivers({ file: null, log, guestAfterMs: 20000 }).seen(GUEST, 1000));
    }],
    ['a broken or a foreign file is none', () => {
        const file = temp();
        ['{"last": 5, "on": 7}', '{"last": "../x", "on": {"../x": true, "ok": "yes"}}', '{', 'null', '[]'].forEach((s) => {
            fs.writeFileSync(file, s);
            const d = createDrivers({ file, log });
            assert.strictEqual(d.who(), null, s);
            d.seen(A, 0);
            assert.strictEqual(d.choice(true), true, s);
        });
        // a folder that cannot be written to: it works for as long as the app runs
        const d = createDrivers({ file: path.join(path.dirname(file), 'none', 'drivers.json'), log });
        d.seen(A, 0); d.switched(true); d.seen(B, 0);
        assert.strictEqual(d.choice(true), false);
        d.seen(A, 0);
        assert.strictEqual(d.choice(false), true);
    }],
];
