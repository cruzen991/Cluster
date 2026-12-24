'use strict';
/* What the Store installs beside the app: the video program in native/turncamera-video/package. The file there is a build, kept in
 * the repository because the Store reads a tool's files from its own folder, so it is held here against its sources. */
const assert = require('assert');
const cp = require('child_process'), fs = require('fs'), path = require('path');
const R = path.join(__dirname, '..', '..');
const N = path.join(R, 'native', 'turncamera-video'), PACK = path.join(N, 'package');
const cfg = require(path.join(R, 'apps', 'mx_turncamera', 'config'));
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const read = (f) => fs.readFileSync(path.join(PACK, f), 'utf8');
const repo = json(path.join(R, 'mgu-repo.json')), part = json(path.join(PACK, 'component.json'));
const app = repo.components.filter((c) => c.id === 'mx_turncamera')[0];
const num = (v) => v.split('.').reduce((n, x) => n * 1000 + Number(x), 0);

module.exports = [
    ['the Store finds it: the repository names its folder, the app needs it, and no newer one than there is', () => {
        const tool = repo.tools.filter((t) => t.id === 'turncamera-video')[0];
        assert.strictEqual(path.join(R, tool.path), PACK);
        assert.deepStrictEqual([part.id, part.kind], ['turncamera-video', 'tool']);
        assert.ok(num(app.requires['turncamera-video']) <= num(part.version));
        // both draw through the same renderer: the app asks for no older one than the program
        assert.ok(num(app.requires['cluster-render']) >= num(part.requires['cluster-render']));
        assert.deepStrictEqual([part.mguHmi, repo.apps.mguHmi], [['ID7'], ['ID7']]);
    }],
    ['every file it names is there, and nothing else', () => {
        const named = part.files.map((f) => f.from || f.path).concat(part.units.map((u) => u.from || u.name), 'component.json').sort();
        const there = fs.readdirSync(PACK).filter((f) => f !== '.DS_Store').sort();
        assert.deepStrictEqual(there, named);
        part.files.forEach((f) => assert.strictEqual(!!(fs.statSync(path.join(PACK, f.path)).mode & 0o111), f.mode === '0755', f.path));
        part.enable.forEach((e) => assert.ok(part.units.some((u) => u.name === e.unit), e.unit));
    }],
    ['the units: the program where the Store puts it, the socket where the app looks for it, its words kept', () => {
        const service = read('turncamera-video.service'), socket = read('turncamera-video.socket');
        assert.ok(/^ExecStart=\/var\/opt\/turncamera-video\/current\/turncamera-video$/m.test(service));
        assert.strictEqual(/^ListenStream=(.*)$/m.exec(socket)[1], cfg.socket);
        assert.ok(/^StandardOutput=journal$/m.test(service) && /^StandardError=journal$/m.test(service));
        assert.ok(!/^\[Install\]/m.test(service), 'the socket starts it, not the start of the car');
    }],
    ['by hand in the car: the program, its units and its README name the same places', () => {
        const src = fs.readFileSync(path.join(N, 'car', 'program.cpp'), 'utf8'), readme = fs.readFileSync(path.join(N, 'README.md'), 'utf8'), service = read('turncamera-video.service');
        const samples = '/run/' + /^RuntimeDirectory=(.*)$/m.exec(service)[1];
        assert.strictEqual(/kSocket = "(.*)"/.exec(src)[1], cfg.socket);
        assert.strictEqual(/samples = "(.*)"/.exec(src)[1], samples);
        assert.ok(readme.indexOf('`' + samples + '/stream.h264`') > 0);
        const run = /^ExecStart=(\S+)$/m.exec(service)[1], asks = readme.match(/^\/\S+ ask .*$/gm);
        assert.deepStrictEqual(asks.map((a) => {
            const m = /^(\S+) ask '(.*)' (\d+)$/.exec(a);
            return [m[1], JSON.parse(m[2]).op, Number(m[3]) > (JSON.parse(m[2]).secs || 0) + 1];      // it waits for the end of the sample
        }), [[run, 'hello', true], [run, 'sample', true]]);
    }],
    ['the licences in it are the ones beside the sources', () => {
        [['COPYING', 'COPYING'], ['NOTICE', 'NOTICE'], ['LICENSE-MPL-2.0.txt', 'vendor/cluster-render/LICENSE'], ['LICENSE-MFX-MIT.txt', 'vendor/waze-on-cluster/mfx/LICENSE']]
            .forEach((p) => assert.strictEqual(read(p[0]), fs.readFileSync(path.join(N, p[1]), 'utf8'), p[0] + ': make package'));
    }],
    ['the program in it: for the head unit\'s processor, of this version and from these sources', () => {
        const b = fs.readFileSync(path.join(PACK, 'turncamera-video'));
        assert.strictEqual(b.slice(0, 5).toString('hex'), '7f454c4602');      // ELF, 64 bit
        assert.strictEqual(b.readUInt16LE(18), 62);                          // x86-64
        const id = cp.execFileSync('sh', [path.join(N, 'docker', 'source-id.sh')], { encoding: 'utf8' }).trim();
        assert.ok(/^[0-9a-f]{12}$/.test(id), id);
        assert.ok(b.includes(id), 'the sources are ' + id + ' now and the program is not from them: make package');
        assert.ok(b.includes('\0' + part.version + '\0'), 'not version ' + part.version);
    }],
];
