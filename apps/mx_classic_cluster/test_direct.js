'use strict';
// The direct engine link (direct.js, dmerpm.js, rpmsource.js) against a gateway made here:  node test_direct.js
const assert = require('assert'), dgram = require('dgram'), net = require('net');
const { Direct, frame } = require('./direct');
const { DmeRpm } = require('./dmerpm');
const { RpmSource } = require('./rpmsource');
const { ReadOnlyDiag } = require('../../kit/runtime/readonly-diag');
const { DidReader } = require('../../kit/runtime/dids');
const quiet = { info() {}, warn() {}, error() {} }, wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIN = [0x62, 0xF1, 0x90, 1, 2, 3];

/** how: { rpm(), delay, mute, noF40C, none } */
function gateway(how) {
    return new Promise((resolve) => {
        const socks = new Set(), seen = [], udp = dgram.createSocket('udp4');
        const tcp = net.createServer((s) => {
            socks.add(s); s.on('close', () => socks.delete(s)); s.on('error', () => {});
            let b = Buffer.alloc(0);
            s.on('data', (d) => {
                b = Buffer.concat([b, d]);
                while (b.length >= 6 && b.length >= 6 + b.readUInt32BE(0)) {
                    const n = b.readUInt32BE(0), body = Array.from(b.slice(6, 6 + n)), kind = b.readUInt16BE(4); b = b.slice(6 + n);
                    if (kind !== 1) continue;
                    const u = body.slice(2); seen.push(u);
                    if (how.mute) continue;
                    const raw = Math.round(how.rpm() * 4), two = [raw >> 8, raw & 255];
                    const r = u[0] === 0x22 && u[1] === 0xF1 ? VIN : how.none ? [0x7F, u[0], 0x31]
                        : u[0] === 0x22 && u[2] === 0x0C ? (how.noF40C ? [0x7F, 0x22, 0x31] : [0x62, 0xF4, 0x0C].concat(two))
                        : u[0] === 1 && u[1] === 0x0C ? [0x41, 0x0C].concat(two) : [0x7F, u[0], 0x31];
                    setTimeout(() => { if (!s.destroyed) s.write(frame(1, [0x12, 0xF4].concat(r))); }, how.delay || 8);
                }
            });
        });
        udp.on('message', (m, f) => { if (m.readUInt16BE(4) === 0x11) udp.send(frame(0x11, [1]), f.port, f.address); });
        tcp.listen(0, '127.0.0.2', () => udp.bind(0, '127.0.0.2', () => resolve({ seen, socks, port: tcp.address().port, callPort: udp.address().port,
            close() { socks.forEach((s) => s.destroy()); tcp.close(); udp.close(); } })));
    });
}
async function rig(how) {
    const g = await gateway(how), got = [], car = { runs: true };
    const src = new RpmSource((v) => got.push({ v, t: Date.now(), by: src.using }));
    const link = new ReadOnlyDiag({}, quiet);
    const direct = new Direct({ log: quiet, port: g.port, callPort: g.callPort, addresses: () => [{ address: '127.0.0.1', call: '127.0.0.2' }],
        ask: async () => { await wait(45); return VIN; }, allowed: () => car.runs });
    link.via = (u, b, ms) => direct.request(u, b, ms).then((r) => (r === undefined ? null : r));       // no usual link here
    const dme = new DmeRpm({ log: quiet, reader: new DidReader(link, { ecu: 0x12 }), direct, running: () => car.runs, onRpm: (v) => src.feed('dme', v, Date.now()) });
    const cds = setInterval(() => src.feed('cds', Math.round((how.cds || how.rpm)() * 4) / 4, Date.now()), 111);
    return { g, got, car, src, link, direct, dme, end() { clearInterval(cds); dme.set(false); g.close(); } };
}
const t0 = Date.now(), rpm = () => 2500 + 1000 * Math.sin((Date.now() - t0) / 700);

(async () => {
    // off: nothing leaves
    let x = await rig({ rpm }); await wait(700);
    assert.strictEqual(x.g.seen.length + x.g.socks.size, 0, 'off: nothing sent');
    // on: tested, then the needle's source once it agrees, at more readings than the car's own
    x.dme.set(true); await wait(4500);
    assert.strictEqual(x.dme.state(), 'connected'); assert.strictEqual(x.src.using, 'dme');
    const last = x.got.filter((r) => r.t > Date.now() - 2000 && r.by === 'dme').length / 2;
    assert(last > 15 && last <= 26, 'readings a second: ' + last);
    assert(x.g.seen.every((u) => (u[0] === 0x22 && u.length === 3) || (u[0] === 1 && u.length === 2)), 'only reads');
    console.log('direct link: ' + last + ' readings a second at 8 ms a reply; ' + x.src.describe(Date.now()));
    await assert.rejects(async () => x.link.physical(0x12, 0x2E, [0xF4, 0x0C, 1]), /not allowed/);
    // the engine stops: the connection closed, nothing more sent, the car's own signal back
    x.car.runs = false; await wait(600); let n = x.g.seen.length; await wait(1200);
    assert.strictEqual(x.g.seen.length, n, 'engine off: nothing sent'); assert.strictEqual(x.g.socks.size, 0, 'and not connected');
    assert.strictEqual(x.src.using, 'cds'); assert.strictEqual(x.dme.state(), 'waiting for the engine');
    // runs again
    x.car.runs = true; await wait(3000); assert.strictEqual(x.src.using, 'dme', 'used again');
    // the connection cut: the car's own signal, no gap
    x.g.socks.forEach((s) => s.destroy()); await wait(1000);
    assert.strictEqual(x.src.using, 'cds'); assert(Date.now() - x.got[x.got.length - 1].t < 200); assert(/not used/.test(x.dme.state()), x.dme.state());
    x.dme.set(false); n = x.g.seen.length; await wait(500); assert.strictEqual(x.g.seen.length, n); assert.strictEqual(x.dme.state(), ''); x.end();
    // engine units that take only the OBD request
    x = await rig({ rpm, noF40C: true }); x.dme.set(true); await wait(4500); assert.strictEqual(x.src.using, 'dme', 'OBD 01 0C'); x.end();
    // a number that is not this engine's speed never reaches the needle
    x = await rig({ rpm: () => 5200 + 900 * Math.sin(Date.now() / 700), cds: () => 1500 }); x.dme.set(true); await wait(4500);
    assert(x.dme.state() === 'connected' && x.got.every((r) => r.by === 'cds'), 'one that differs is not used'); x.end();
    // none at all: given up, tried later
    x = await rig({ rpm, none: true }); x.dme.set(true); await wait(4000); n = x.g.seen.length; await wait(700);
    assert.strictEqual(x.dme.state(), 'no engine speed over it'); assert.strictEqual(x.g.seen.length, n); assert.strictEqual(x.src.using, 'cds'); x.end();
    // it stops answering
    const how = { rpm }; x = await rig(how); x.dme.set(true); await wait(4000); assert.strictEqual(x.src.using, 'dme'); how.mute = true; await wait(1500);
    assert.strictEqual(x.src.using, 'cds', 'silent: the car\'s own'); assert(!x.direct.ready); x.end();
    // a slow link is no gain and is not used
    x = await rig({ rpm, delay: 60 }); x.dme.set(true); await wait(2500); assert(/not quicker/.test(x.dme.state()), x.dme.state()); x.end();
    console.log('direct link self-check ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
