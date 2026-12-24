'use strict';
/**
 * ARC Cluster - custom gauges on the instrument cluster (the Arc style).
 *
 * The app reads the car's speed, engine speed, oil temperature, gear and fuel level the way
 * the other kit apps do (kit/car.js, SOME/IP fields the head unit already receives) and draws
 * the dials on the cluster through cluster-render (cluster.js). Its own screen in the head
 * unit shows a small copy of the dials, the cluster's state and the settings.
 *
 * Safety rules kept here:
 *   - no demo data ever reaches the cluster unless the "Demo" setting is on;
 *   - values older than STALE_MS park the needles at zero and blank the LCDs, rather than
 *     freezing a speed that is no longer true;
 *   - the start-up sweep only runs with the car standing still.
 */
const mgu = require('./kit/mgu');
const { Canvas } = require('./kit/canvas');
const Car = require('./kit/car');
const F = require('./faces');
const { ClassicCluster, tachMax } = require('./cluster');
const { Guard } = require('./guard');
const { RpmSource } = require('./rpmsource');
const { Direct } = require('./direct');
const { DmeRpm } = require('./dmerpm');
const TEMP_EVERY_MS = 10000;   // oil and coolant temperatures: once every 10 s

const W = 1600, H = 520;
const STALE_MS = 1500;
const START_DELAY_MS = 1500;       // the cluster starts this long after the app
const TOGGLE_MS = 1000;            // presses of on / off closer than this are one press
const KOMBI = 'de.bmw.infotainment.KombiIF';
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const MDRIVE = 'de.bmw.infotainment.misc.MDrive';
const BASIC = 'de.bmw.infrastructure.analytics.BasicDataSet';
const ENV = 'de.bmw.infrastructure.EnvironmentalInformation';
const IAT_MS = 2000;               // intake air temperature: one read from the engine unit every 2 s (arc style only)
const RUNNING_RPM = 400;           // the engine runs above this
const ENGINE_GRACE_MS = 60000;     // the engine unit is asked for the intake temperature until this long after it ran
const IAT_MISSES = 5, IAT_REST_MS = 60000;
const IAT_STALE_MS = 15000;        // and shown as -- when the last good one is older than this
const { modeOf, boostPsiOf } = require('./modes');
const { GearMode } = require('./gearmode');
const { BoostGate } = require('./boostgate');

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const S = () => ({
            on: settings.get('on') !== false,
            units: settings.get('units') || 'mph',
            tempUnit: settings.get('tempUnit') || 'f',
            redline: Number(settings.get('redline')) || 7000,
            sweep: settings.get('sweep') !== false,
            backdrop: 'full',                         // 0.15.3: no longer a setting; the Arc layout always hides the stock gauges
            // 0.15.0: no longer settings (a value saved before is ignored): the M340i's 59 l tank, boost over the
            // air outside (gauge), the dials where they are, Arc style, pre-loaded drawing, smooth needle
            tank: 59,
            boostRef: 'gauge',
            dx: 0,
            dy: 0,
            demo: settings.get('demo') === 'on',
            retake: settings.get('retake') === true,
            style: 'arc',
            layout: settings.get('layout') === 'moon' ? 'moon' : 'arc',                                // 0.22.0 (moon.js)
            torqueUnit: 'lbft',
            torqueShow: false,                       // 0.15.1: the torque readout is gone (its code stays, off)
            needleResponse: settings.get('needleResponse') === 'smooth' ? 'smooth' : 'fast',       // 0.19.0 (needlepath.js)
            bottomStrip: 'open',                     // 0.22.0: BMW's own bottom bar always shows (covered, the cluster draws black boxes)
            notch: settings.get('notch') !== false,
            arcBg: ['grid', 'duskTop', 'streaks'].indexOf(settings.get('arcBg')) >= 0 ? settings.get('arcBg') : 'dusk',
            shift: settings.get('shift') !== false,
            boostStyle: settings.get('boostStyle') === 'bar' ? 'bar' : 'number',    // 0.16.0
            needles: 'preload',                      // falls back to rotating by itself if the renderer refuses (cluster.js)
        });

        // fuel: litres in the tank from the cluster's own range / tank status
        // and the range and odometer for the centre panel, from the same field
        let fuelL = null, rangeKm = null, odoKm = null, modeText = '';
        // boost: the sport display's boost pressure (FES statusSwitchDriveDynamicSport2), raw x 0.01 bar,
        // 255 = no value; the scaling is the idrive7-apps Live Data app's (marked "scale?" there)
        let boostBar = null, boostAt = 0;
        const gate = new BoostGate();          // 0.18.2: no overboost shown when the throttle shuts (boostgate.js)
        // outside temperature (raw x 0.5 - 40 deg C, 255 = none; the kit apps' scaling), for the arc style
        let outsideC = null, outsideAt = 0;
        const gm = new GearMode();
        // the engine speed: from whichever signal comes more often (rpmsource.js); each new reading
        // goes to the needle at once, not at the next tick of the read loop below
        let rpmSeq = 0, rpmNow = 0, rpmEvery = 111, pushReading = () => {}, liveNow = false;
        // oil and coolant temperatures: shown as they were at most TEMP_EVERY_MS ago (they change slowly; a
        // value flicking between two degrees redrew its readout); a first value, or one after none, at once
        let temps = { at: 0, oilC: null, coolC: null };
        const heldTemps = (d, now) => {
            const oilC = typeof d.oil === 'number' ? d.oil : null, coolC = typeof d.coolant === 'number' ? d.coolant : null;
            if (now - temps.at >= TEMP_EVERY_MS || (temps.oilC === null && oilC !== null) || (temps.coolC === null && coolC !== null)) temps = { at: now, oilC, coolC };
            return temps;
        };
        const rpmSrc = new RpmSource((rpm, every) => { rpmNow = rpm; rpmEvery = every; rpmSeq++; pushReading(rpm, rpmSeq, every); });
        const seenVals = {};
        const seen = (what, raw) => {
            const k = what + ':' + raw;
            if (seenVals[k] || Object.keys(seenVals).length > 40) return;
            seenVals[k] = true; log.info(what + ' ' + JSON.stringify(raw));
        };
        // no torque readout; the car's torque is read only to see the throttle shut (boostgate.js)
        const car = new Car(ctx, ['rpm', 'speed', 'temps', 'gear'], {
            [ENV]: { ExteriorTemperature: (v) => {
                const r = v && v.temperatureExterior;
                if (typeof r === 'number' && r >= 0 && r < 255) { outsideC = r * 0.5 - 40; outsideAt = Date.now(); }
            } },
            [KOMBI]: { statusRangeTankStatus: (v) => {
                if (!v) return;
                const l = v.fluidLevelFuelTank, r = v.range, o = v.mileageKilometre;
                if (typeof l === 'number' && l >= 0 && l < 255) fuelL = l;
                if (typeof r === 'number' && r >= 0 && r < 4095) rangeKm = r;
                if (typeof o === 'number' && o >= 0 && o < 16777215) odoKm = o;
            } },
            // the gear readout's D / S / manual (gearmode.js): the gearbox's own display data, else the
            // lever and the paddles; each first value logged, to see what this car sends
            [MDRIVE]: { dataDisplayGearbox: (v) => { const r = v && v.displayProgramGearbox; seen('gearbox program', r); gm.onProgram(r); } },
            [BASIC]: { basicDataSet: (v) => {
                if (!v) return;
                const q = v.qualifierStatusEngineSpeed;
                if (typeof v.statusEngineSpeed === 'number' && (q === undefined || q === 1 || q === 2 || q === 'SIGNALWERT_IST_GUELTIG_UND_ABGESICHERT_UND_PLAUSIBILISIERT' || q === 'SIGNALWERT_IST_GUELTIG_NOCKENWELLENNOTLAUF')) {
                    if (!seenVals.bdsRpm) { seenVals.bdsRpm = true; log.info('basic data engine speed ' + v.statusEngineSpeed + ' (raw)'); } rpmSrc.feed('bds', v.statusEngineSpeed, Date.now());
                }
                const r = v.operationGearSelectorSwitch; if (r === undefined) return; seen('lever', r); gm.onLever(r, Date.now());
            } },
            [FES]: {
                operationPaddleSwitch: (v) => { const r = v && v.operationPaddleSwitch; seen('paddle', r); gm.onPaddle(r, Date.now()); },
                statusFESVehicleDynamicSwitchHMI: (v) => {
                    const raw = v && v.actualValueModeDrivingExperience, m = modeOf(raw);
                    if (m !== modeText && m !== null) log.info('drive mode ' + JSON.stringify(raw) + ' -> ' + m);
                    if (m !== null) modeText = m;
                },
                statusActualValueTorque2: (v) => {
                    const r = v && v.actualValueTorqueCrankshaft;          // x 0.5 - 1023.5 Nm; from 4095 invalid
                    if (typeof r === 'number' && r >= 0 && r < 4095) gate.torque(Math.max(0, r * 0.5 - 1023.5), Date.now());
                },
                statusSwitchDriveDynamicSport2: (v) => {
                    const b = v && v.displayBoostPressure;
                    if (typeof b === 'number' && b >= 0 && b < 255) { boostBar = b * 0.01; boostAt = Date.now(); }
                },
            },
        });
        car.setRedline(S().redline);
        let lastTick = 0;
        // how often the car sends a new rpm: the needle glides from one to the next over that time
        let rpmLast = null, engineAt = 0;
        car.onSample((d, t) => {
            lastTick = Date.now();
            if (!d.demo && d.rpm > RUNNING_RPM) engineAt = lastTick;
            if (!d.demo && typeof d.rpm === 'number' && d.rpm !== rpmLast) { rpmLast = d.rpm; rpmSrc.feed('cds', d.rpm, lastTick); }
        }, () => { lastTick = 0; });

        /* ---------- on / off, and the guard that turns it off by itself ---------- */
        let tripped = '';
        const guard = new Guard({
            dir: ctx.dataDir, log,
            disable: (why) => { tripped = why; log.warn('cluster turned off by the guard: ' + why); settings.set('on', false); },
        });
        const cluster = new ClassicCluster({
            log, settings: S, app: ctx.spec.id,
            onTarget: (state, holder, reason) => guard.target(state, holder, reason),
            onDisconnected: () => guard.disconnected(),
            onError: (e) => guard.error(e),
        });
        // only while the read loop below shows the car's own data (not the demo drive, not stale data):
        // otherwise a pushed reading and the tick would steer the needle two ways
        pushReading = (rpm, seq, every) => { if (liveNow && !car.data().demo) cluster.reading(rpm, seq, every); };
        const apply = () => {
            const on = S().on;
            if (on && !cluster.enabled) guard.want();
            if (!on && cluster.enabled) guard.off();
            cluster.enable(on);
        };
        if (!guard.boot()) {
            tripped = guard.status().tripped;
            if (S().on) settings.set('on', false);
        }
        cluster.start();
        // the cluster starts a moment after the app, so the app's own screen opens first
        let started = false, toggling = null, sweepMsg = null;
        setTimeout(() => { started = true; apply(); }, START_DELAY_MS);
        settings.onChange((key, value) => {
            if (!started) return;                 // picked up when the cluster starts
            const s = S();
            if (key === 'redline') car.setRedline(s.redline);
            if (key === 'on' && value === true) { tripped = ''; guard.retry(); }
            if (key !== 'on') guard.settingChanged();      // a rebuild it causes is not a failure
            if (key === 'retake' && cluster.enabled) { cluster.enable(false); }     // the layers are made again with it
            cluster.build();
            apply();
        });

        /* ---------- intake air temperature, only while the arc style is on the cluster ----------
         * Read from the engine unit (DME, 0x12) over the head unit's diagnostic link, READ-ONLY
         * (kit/readonly-diag.js: it refuses anything but 0x22 / OBD 01 reads), the candidates M Vitals
         * uses (app.json config.dme.iat). The link is made the first time it is needed. */
        let iatC = null, iatAt = 0, iatBusy = false, iatMiss = 0, iatNext = 0, diag = null, dme = null;
        // the engine running now, by the car's own signal (never by what the link itself reads)
        const running = () => rpmLast > RUNNING_RPM && lastTick > 0 && Date.now() - lastTick < 2 * STALE_MS && !car.data().demo;
        const openDiag = () => {
            if (diag) return;
            const { ReadOnlyDiag } = require('./kit/readonly-diag');
            const { DidReader } = require('./kit/dids');
            const link = new ReadOnlyDiag(ctx.signals, log, { silentAfter: Infinity });      // paced below instead of skipped for good
            link.quiet = true;
            link.init().catch((e) => log.warn('diagnostic link: ' + e));
            diag = new DidReader(link, { ecu: 0x12 });
            // the direct link (setting directLink): behind the same read-only check, the usual link when it is not in use
            const direct = new Direct({ log, allowed: () => link.available && running(),
                ask: (unit, b) => link.physical(unit, b[0], b.slice(1), 1500, (u) => u[0] === b[0] + 0x40 && u[1] === b[1] && u[2] === b[2]) });
            link.via = (unit, b, ms) => (unit === 0x12 ? direct.request(unit, b, ms) : undefined);
            dme = new DmeRpm({ log, reader: diag, direct, running, onRpm: (r) => rpmSrc.feed('dme', r, Date.now()) });
        };
        const directSync = () => {
            const on = settings.get('directLink') === true && cluster.enabled;
            if (on) openDiag();
            if (dme) dme.set(on);
        };
        process.on('exit', () => { if (dme) dme.set(false); });
        setInterval(directSync, 1000);
        setInterval(async () => {
            const s = S();
            // nothing is asked of a parked car: requests can keep it from going to sleep
            if (iatBusy || s.style !== 'arc' || !cluster.enabled || Date.now() - engineAt > ENGINE_GRACE_MS || Date.now() < iatNext) return;
            iatBusy = true;
            try {
                openDiag();
                const cfg = (ctx.spec.config && ctx.spec.config.dme) || {};
                const v = await diag.value('iat', cfg.iat);
                if (v !== null && v > -40 && v < 150) { iatC = v; iatAt = Date.now(); iatMiss = 0; }
                else if (++iatMiss >= IAT_MISSES) iatNext = Date.now() + IAT_REST_MS;      // no answer: once a minute until there is one
            } catch (e) { log.warn('intake temperature: ' + (e && e.message || e)); }
            iatBusy = false;
        }, IAT_MS);

        /* ---------- values for the cluster, 30 times a second ---------- */
        const read = () => {
            const s = S(), d = car.data(), now = Date.now();
            const fresh = lastTick && now - lastTick < STALE_MS;
            const usable = fresh && (!d.demo || s.demo);
            liveNow = usable && !d.demo;
            const dist = (km) => (km === null ? '---' : commas(Math.round(s.units === 'kmh' ? km : km / 1.609344)));
            const du = s.units === 'kmh' ? 'km' : 'mi';
            const demo = d.demo && s.demo;
            const info = { modeText: demo ? 'Sport' : modeText, rangeText: (demo ? '312' : dist(rangeKm)) + ' ' + du, rangeKm: demo ? 502 : rangeKm, odoText: (demo ? '23,817' : dist(odoKm)) + ' ' + du,
                // slow values: shown while they are recent, whatever the engine is doing
                outsideC: demo ? 18 : outsideC,     // the car sends it only when it changes: the last one stays true
                iatC: demo ? 34 : (now - iatAt < IAT_STALE_MS ? iatC : null) };
            if (!usable) return Object.assign({ speed: 0, rpm: 0, fuel: null, oil: null, oilC: null, coolC: null, boost: null, boostPsi: null, torqueNm: null, speedText: '---', gearText: '-', live: false }, info);
            const kmh = d.speed || 0, speed = s.units === 'kmh' ? kmh : kmh / 1.609344;
            const { oilC, coolC } = heldTemps(d, now);
            const oilDial = oilC === null ? null : s.tempUnit === 'f' ? ((oilC * 9 / 5 + 32) - 120) / 180 : (oilC - 50) / 100;
            const fuel = d.demo ? 0.62 : fuelL === null ? null : fuelL / s.tank;
            const boostPsi = d.demo ? Math.max(0, Math.min(19, ((d.rpm || 0) - 1500) / 3500 * 19)) : gate.show(boostPsiOf(boostBar, boostAt, now, s.boostRef), now);
            return {
                speed, rpm: d.demo ? d.rpm || 0 : rpmNow, rpmSeq: d.demo ? null : rpmSeq, rpmEvery, fuel, oil: oilDial, oilC, boostPsi, boost: boostPsi === null ? null : boostPsi / F.BOOST_MAX,
                coolC, torqueNm: typeof d.torque === 'number' ? d.torque : null,
                speedText: String(Math.round(speed)), gearText: gearText(d, gm), live: !d.demo,
                rangeText: info.rangeText, rangeKm: info.rangeKm, odoText: info.odoText, modeText: info.modeText, outsideC: info.outsideC, iatC: info.iatC,
            };
        };
        setInterval(() => cluster.update(read()), 1000 / 30);

        /* ---------- the head unit screen: the status, as text ----------
         * Twice a second, and a frame that has not changed is not sent again (the kit compares
         * pixels), so with steady values the app does almost nothing here. 0.8.0 drew two small
         * moving dials here four times a second: every frame changed and was re-encoded. */
        let drawnAt = 0;
        ctx.loop('MAIN', 2, () => {
            const t = ctx.theme(), s = S(), v = read(), st = cluster.status();
            // live, every frame differs and is drawn and encoded whole: once a second then, to leave the time to the needle
            const changing = (toggling && Date.now() - toggling.at < 2 * TOGGLE_MS) || (sweepMsg && Date.now() - sweepMsg.at < 1000);
            if (v.live && !changing && Date.now() - drawnAt < 950) return null;
            drawnAt = Date.now();
            const cv = new Canvas(W, H).clear(t.bg);
            const mid = W / 2, col = st.target === 'shown' ? '#2fd27a' : st.target === 'idle' && !s.on ? t.dim : '#ffb020';
            cv.text('ARC Cluster', mid, 110, 44, t.text, { font: 'bold', align: 'center', literal: true });
            const busy = toggling && Date.now() - toggling.at < TOGGLE_MS;
            cv.text(busy ? (toggling.on ? 'Turning on...' : 'Turning off...') : !s.on ? (tripped ? 'Off for safety' : 'Off: stock cluster') : label(st.target),
                mid, 190, 44, busy ? t.text : col, { font: 'bold', align: 'center', literal: true });
            const why = !s.on ? (tripped ? 'Turned itself off: ' + tripped : 'Press "Cluster on / off" to show the dials') : st.reason;
            if (why) wrap(why, 60).slice(0, 2).forEach((line, i) => cv.text(line, mid, 236 + i * 28, 22, t.dim, { align: 'center', literal: true }));
            cv.text(v.live ? 'Live car data' : (s.demo ? 'Demo data' : 'No car data: needles parked'), mid, 302, 24, t.dim, { align: 'center', literal: true });
            cv.text(v.speedText + ' ' + (s.units === 'kmh' ? 'km/h' : 'mph') + '   ' + Math.round(v.rpm) + ' rpm   ' + v.gearText,
                mid, 350, 32, t.text, { align: 'center', literal: true });
            const extra = [v.oilC !== null ? 'Oil ' + fmtTemp(v.oilC, s.tempUnit) : '', v.boostPsi != null ? 'Boost ' + v.boostPsi.toFixed(1) + ' psi' : '',
                st.budget ? 'Link ' + st.budget : ''].filter(Boolean).join('   ');
            if (extra) cv.text(extra, mid, 388, 22, t.dim, { align: 'center', literal: true });
            // diagnostics: what cluster-render says about each group of layers (a photo of this helps)
            if (s.on) {
                const groups = Object.keys(st.groups).map((n) => {
                    const g = st.groups[n];
                    return n + ' ' + Object.keys(g.counts).map((k) => g.counts[k] + ' ' + k).join('/') + (g.why ? ' (' + g.why + ')' : '');
                }).join(' | ');
                const sweepNote = sweepMsg && Date.now() - sweepMsg.at < 4000 ? '  Sweep: ' + sweepMsg.text : (st.sweeping ? '  Sweeping' : '');
                const lines = ['Layers: ' + st.layers + ' of ' + (st.mode === 'preload' ? 64 : 8) + '   Drawing: ' + (st.mode === 'preload' ? 'pre-loaded' : st.mode) + '   rpm from the car: ' + (v.live ? rpmSrc.describe(Date.now()) : '-') + sweepNote]
                    .concat(dme && dme.on ? wrap('Direct engine link: ' + dme.state(), 74) : [])
                    .concat(st.preloadOff ? wrap('Pre-loaded off (' + st.preloadOff + ')' + (/memory/.test(st.preloadOff) ? ': other apps on the cluster renderer (maps, say) use its memory; turn one off and restart this' : /too many layers/.test(st.preloadOff) ? ': update cluster-render to 0.4.2 or later' : ''), 74) : [])
                    .concat(st.frames ? ['Needle frames late (over 25 ms) ' + (st.frames.partial ? 'so far' : 'in the last minute') + ': ' + st.frames.late + ', longest ' + st.frames.max + ' ms'] : [])
                    .concat(wrap(groups, 74))
                    .concat(st.refused ? wrap('Refused ' + st.refused + ': ' + st.lastRefused, 74) : []);
                lines.slice(0, 5).forEach((line, i) => cv.text(line, mid, 420 + i * 22, 17, t.dim, { align: 'center', literal: true }));
            }
            return ui.image('MAIN_GFX', cv);
        });
        // on / off: one press is one change. Presses within TOGGLE_MS of the last are ignored
        // (0.8.0 blocked for seconds turning on, so a second press queued up and turned it off again)
        ui.onClick('BTN_TOGGLE', () => {
            const now = Date.now();
            if (toggling && now - toggling.at < TOGGLE_MS) return;
            toggling = { at: now, on: !S().on };
            settings.set('on', toggling.on);
            if (!started) { started = true; apply(); }
        });
        process.on('exit', () => cluster.stop());
        ui.onClick('BTN_SWEEP', () => {
            const why = cluster.startSweep(false);
            sweepMsg = { at: Date.now(), text: why ? 'not run: ' + why : 'running' };
        });
        log.info('arc cluster started');
    },
});

function wrap(s, n) {
    const out = [];
    let line = '';
    String(s).split(' ').forEach((w) => { if ((line + ' ' + w).trim().length > n) { out.push(line); line = w; } else line = (line + ' ' + w).trim(); });
    if (line) out.push(line);
    return out;
}
function gearText(d, gm) {
    if (gm) gm.onStage(d.stage);
    if (d.stage === 'P') return 'P';
    if (d.stage === 'R' || d.gear === -1) return 'R';
    if (d.stage === 'N') return 'N';
    // in drive: D3, S3 in the sport gate, 3 alone while shifting by hand (gearmode.js)
    if (typeof d.gear === 'number' && d.gear > 0) return d.stage === 'D' ? (gm ? gm.text(d.gear, Date.now()) : 'D' + d.gear) : String(d.gear);
    if (d.stage === 'D') return 'D';
    return d.gear === 0 ? 'N' : '-';
}
function label(state) {
    return { shown: 'On the cluster', parked: 'Waiting: cluster busy', acquiring: 'Asking the cluster', waiting: 'Waiting for the cluster',
        lingering: 'Leaving the cluster', idle: 'Starting', unavailable: 'Cluster not available', disconnected: 'Cluster renderer missing' }[state] || state;
}
function commas(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function fmtTemp(c, unit) { return unit === 'f' ? Math.round(c * 9 / 5 + 32) + ' °F' : Math.round(c) + ' °C'; }
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;

