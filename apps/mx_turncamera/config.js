'use strict';
/** TurnCamera (mx_turncamera) - the numbers. Node 8. */
module.exports = {
    // the cluster's map area (cluster-render's `map` target). The picture takes all of it, as the maps of Google, Waze and
    // Apple do there, and BMW's numbers lie over its two sides: the speed on the left, the range and the drive mode on the right.
    // The cluster itself fades whatever is there toward both sides, over a picture of ours as over BMW's own map (measured on
    // photos of a G05, pages.js), so the app does not ask the video program to dim them too (`lit`): it was too dark twice over.
    map: { w: 1088, h: 480 },

    // the camera unit (camera.js)
    askEveryMs: 500,            // the view is asked for again this often until the camera unit shows it (a G05 needs 0.1-0.4 s)
    askAnew: 2,                 // this many asks in vain over ICAM2Proxy: let go, attached anew and asked again, once
    anewMs: 2000,               // that long for it
    askTries: 6,                // this many asks on one way (ICAM2Proxy, XView3D), then the other
    refusedMs: 15000,           // neither way gave it: the next try after this long
    keepMs: 60000,              // the last view stays asked for this long after the picture went (the next signal is quicker)
    backMs: 3000,               // a view given back and still there after this long: the client is detached
    parkedMs: 30000,            // not in D this long: the camera given back and let go
    attachRetryMs: 10000,
    stateEveryMs: 2000,         // the camera unit's state read this often while a side is wanted (it does not always notify)

    guestAfterMs: 20000,        // the guest signed in after a driver: whose switch it is only after this long (drivers.js)

    testMs: 20000,              // "Left camera" / "Right camera" on the app's page: shown this long ...
    testMaxKmh: 5,              // ... and only standing still

    // the video program (link.js, native/turncamera-video)
    socket: '/dev/shm/turncamera-video/sidecam.sock',
    leaseMs: 1500,              // the program hides the picture when the app has not renewed it for this long
    renewMs: 400,
    retryMs: 3000,              // not there: tried again this often

    statusLogMs: 5 * 60000,
};
