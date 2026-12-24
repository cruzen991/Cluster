'use strict';
const assert = require('assert');
const fs = require('fs'), path = require('path');

const APP = path.join(__dirname, '..', '..', 'apps', 'mx_turncamera');
const MAX_ROWS = 20;     // a longer list in BMW's menu made the iDrive knob stop (73 rows did)
const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const src = (f) => fs.readFileSync(path.join(APP, f), 'utf8');

module.exports = [
    ['every setting has a default that is one of its options, and at most 20 rows', () => {
        spec.settings.forEach((s) => {
            if (s.type === 'choice') {
                assert.ok(s.options.length <= MAX_ROWS, s.key);
                assert.ok(s.options.some((o) => o[0] === s.default), s.key + ': ' + s.default);
            } else assert.strictEqual(typeof s.default, 'boolean', s.key);
        });
        assert.deepStrictEqual(spec.settings.map((s) => s.key), ['active', 'drivers', 'mirror', 'hold', 'minSpeed', 'ready']);
        // not turned over, also in a car that kept the old default
        const m = spec.settings.filter((s) => s.key === 'mirror')[0];
        assert.deepStrictEqual([m.default, m.reset], [false, 1]);
    }],
    ['every interface, field and method the app uses is asked for in app.json, and only those', () => {
        const S = spec.signals;
        const used = { 'de.bmw.body.Light': 'main.js', 'de.bmw.infotainment.vehicle.Vehicle2': 'drive.js', 'de.bmw.infrastructure.VehicleInformation': 'drive.js',
            'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy': 'camsvc.js', 'de.bmw.dass.XView3D': 'camsvc.js' };
        assert.deepStrictEqual(Object.keys(S).sort(), Object.keys(used).sort());
        Object.keys(used).forEach((i) => {
            const s = src(used[i]);
            assert.ok(s.indexOf("'" + i + "'") > 0, i + ' in ' + used[i]);
            Object.keys(S[i]).filter((k) => k[0] !== '_').concat(S[i]._methods || []).forEach((k) => assert.ok(s.indexOf(k) > 0, k + ' in ' + used[i]));
        });
        // read on demand: needs the getter
        assert.ok(/r/.test(S['de.bmw.dass.XView3D'].CurrentState) && /r/.test(S['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'].currentState));
        // what a car may lack must not stop the install
        ['de.bmw.body.Light', 'de.bmw.dass.XView3D', 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'].forEach((i) => assert.ok(S[i]._optional, i));
        assert.strictEqual(spec.mguAppStartType, 'autostart');
    }],
    ['the app\'s own files use nothing newer than Node 8', () => {
        fs.readdirSync(APP).filter((f) => /\.js$/.test(f)).forEach((f) => {
            const s = src(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
            [/\?\.[^\d]/, /\?\?/, /\.flat\(/, /\.flatMap\(/, /Object\.fromEntries/, /catch\s*\{/, /\.at\(-/, /\.matchAll\(/, /\.allSettled\(/, /\d_\d/, /#[a-z]+\s*[=(;]/].forEach((re) => assert.ok(!re.test(s), f + ': ' + re));
        });
    }],
];
