'use strict';
/**
 * drive.js - the car's speed and the selector's position, nothing else. Node 8.
 *
 * Not the kit's Car class: that one keeps a made-up drive running 20 times a second for its demo, which this app, always
 * running, has no use for. The scaling and the gear decoding are the kit's (BMW's own).
 *
 *   const drive = createDrive({ signals, log, guard, onStage });
 *   drive.get() -> { speed: km/h, stage: 'P' | 'R' | 'N' | 'D' }     undefined: not sent (yet); N also for "N or P"
 */
const { selectionOf } = require('./kit/car');

const VEHICLE2 = 'de.bmw.infotainment.vehicle.Vehicle2', INFO = 'de.bmw.infrastructure.VehicleInformation';
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };

function createDrive(o) {
    const d = { speed: undefined, stage: undefined };
    const stage = (s) => { if (s === undefined || s === d.stage) return; d.stage = s; o.log.info('gear: ' + s); if (o.onStage) o.onStage(s); };
    const watch = (iface, on) => {
        Object.keys(on).forEach((k) => { on[k] = o.guard(k, on[k]); });
        o.signals.watch(iface, '1', on, o.log).then((s) => { if (s.error) o.log.warn(iface + ': ' + s.error); }, (e) => o.log.warn(iface + ': ' + e));
    };
    watch(VEHICLE2, { statusCarSpeed2: (v) => {
        const raw = v && v.speedVehicleCentreOfGravity;
        if (typeof raw === 'number' && raw !== 65535) d.speed = raw * 0.015625;
    } });
    watch(INFO, {
        statusGearboxDrive: (v) => stage(STAGES[v && v.statusActualStageDrive]),
        DataPowerTrain2: (v) => { const s = selectionOf(v && v.statusGearSelectionDrive); if (s) stage(s.stage || 'N'); },
    });
    return { get: () => ({ speed: d.speed, stage: d.stage }) };
}

module.exports = { createDrive };
