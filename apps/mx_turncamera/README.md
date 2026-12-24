# TurnCamera

Turn signal on in D: that side's 360° camera shows in the middle of BMW's own cluster, where the map is. Signal off: it
stays 2 more seconds, then the map is back. For BMWs with iDrive 7 and the 360° (Surround View) cameras.

![The app's page](../../docs/turncamera.png)

*A drawing made on a computer: the road and the values are made up.*

Based on open-source code, with the video program compiled from source for this repository. The copyright notices are in the
licence files below. **It has not run in a car yet.**

- **Only an aid.** Look in the mirrors and over your shoulder as always.
- **The middle of the cluster must be set to the map.** BMW's assisted-driving view there hides the picture.
- **ARC Cluster off:** it is drawn over the map and covers the picture.
- **Not together with another side or front camera app:** they ask the same camera unit.
- It needs cluster-render 0.9.2, idrive7-renderd 2.1.7 and mgu-inputgate 1.0.0 or newer.

First time: install, restart the head unit once, and parked press *Left camera*, then *Right camera* on the app's page.
To remove it, uninstall **TurnCamera** and **TurnCamera video** in the Store.

It reads the turn signal, speed, gear and driver profile, asks the camera unit for a side view and gives it back. It has no
internet access and changes no coding or BMW files.

Tests: `node test/run.js`, and `make -C native/turncamera-video test`. The video program is built by
`native/turncamera-video/build.sh`.

Licences: the app is MIT (`LICENSE`, `NOTICE`); the video program is GPL-3.0-or-later (`native/turncamera-video/COPYING`,
`NOTICE`).
