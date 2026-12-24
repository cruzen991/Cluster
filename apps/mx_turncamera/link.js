'use strict';
/**
 * link.js - the connection to the video program (native/turncamera-video), which receives the camera's stream, picks the
 * frames of the asked side, cuts and turns them and draws them on the cluster. Node 8, never throws out.
 *
 * One JSON object per line on a unix socket.
 *   app -> program: { op: 'hello', v: 1, app }
 *                   { op: 'show', camera: 'left' | 'right', lease, box: { x, y, w, h }, zoom, across, down, mirror }
 *                     the box in the map area's pixels; with lit: { x, w } the picture is dimmed beside these columns
 *                   { op: 'hide' }
 *   program -> app: { v: 1, version, state: { ... } }, of which the page uses
 *                     shown (a picture of the asked side is on the cluster), fps, size ('1280x480'), packets, camera (the
 *                     last picture's: 'left', 'right', 'front', 'rear', 'two', 'none'), map ('hidden' | 'waiting' | 'shown' |
 *                     'blocked': the cluster's centre is not on the map), fault (nothing, or a word for what is wrong)
 *                   and the log has the rest: error (the fault in its own words), units, gaps (packets lost), thrown (pieces
 *                     cut short or of a kind it does not know), sets (parameter sets came, and nothing was lost since),
 *                     decoded, pictures, doubtful (pictures not shown: not certainly this side's, or something missing),
 *                     doubt (why the last one was), tag, keyMs, firstMs, decoder, sample
 *
 * show is a lease: the program takes the picture away by itself when it was not renewed for `lease` ms, so a stopped or
 * hung app never leaves one on the cluster.
 *
 *   const link = createLink({ cfg, log, guard, app, net?, onState });
 *   link.tick(show | null, now)       show: what to show now, sent when it changes and renewed every cfg.renewMs
 *   link.up() / link.state() / link.close()
 */
const MAX_LINE = 64 * 1024;

function createLink(o) {
    const cfg = o.cfg, net = o.net || require('net');
    let sock = null, up = false, buf = '', tried = -Infinity, state = null, version = null, sent = null, sentAt = 0, said = false;
    const write = (m) => {
        if (!sock || !up) return false;
        try { sock.write(JSON.stringify(m) + '\n'); return true; } catch (e) { drop(); return false; }
    };
    function drop() {
        const s = sock;
        sock = null; up = false; buf = ''; state = null; sent = null;
        if (s) { try { s.removeAllListeners(); s.on('error', () => {}); s.destroy(); } catch (e) { /* gone */ } }
        if (o.onState) o.onState(null);
    }
    const line = (l) => {
        let m = null;
        try { m = JSON.parse(l); } catch (e) { return; }
        if (!m || typeof m !== 'object') return;
        if (m.version && m.version !== version) { version = String(m.version); o.log.info('video program ' + version); }
        if (m.state) { state = m.state; if (o.onState) o.onState(state); }
    };
    function connect(now) {
        tried = now;
        try {
            const s = net.createConnection(cfg.socket);
            sock = s;
            s.setEncoding('utf8');
            s.on('connect', o.guard('link connect', () => { if (sock !== s) return; up = true; said = false; write({ op: 'hello', v: 1, app: o.app }); }));
            s.on('data', o.guard('link data', (d) => {
                buf += d;
                const parts = buf.split('\n');
                buf = parts.pop();
                if (buf.length > MAX_LINE) { drop(); return; }
                parts.forEach(line);
            }));
            s.on('error', o.guard('link error', (e) => { if (!said) { said = true; o.log.warn('video program not there: ' + (e && e.code || e)); } }));
            s.on('close', o.guard('link close', () => { if (sock === s) drop(); }));
        } catch (e) { drop(); }
    }
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return {
        tick(show, now) {
            if (!sock && now - tried >= cfg.retryMs) connect(now);
            if (!up) return;
            if (!show) { if (sent !== null && sent !== 'hide') { if (write({ op: 'hide' })) sent = 'hide'; } return; }
            if (same(show, sent) && now - sentAt < cfg.renewMs) return;
            if (write(Object.assign({ op: 'show', lease: cfg.leaseMs }, show))) { sent = show; sentAt = now; }
        },
        up: () => up,
        state: () => state,
        version: () => version,
        close() { if (up) write({ op: 'hide' }); drop(); },
    };
}

module.exports = { createLink };
