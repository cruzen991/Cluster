# turncamera-video

The video program behind [TurnCamera](../../README.md): it takes the camera unit's stream, finds the pictures of the
side the app asks for, cuts and turns them over like a mirror, and lays them over the cluster's map.

It is written and tested on a computer. **It has not run in a car yet.** The last section but one says
[how to look at it there by hand](#by-hand-in-the-car).

## The way of a picture

| step | file |
|---|---|
| the camera unit's stream, joined on the head unit's media bus (AVB) while an app is there | `car/stream.*`, over `vendor/waze-on-cluster/avb_source.*` |
| RTP packets to whole H.264 units, lost packets noticed | `vendor/waze-on-cluster/` |
| which camera a unit is from: the tag the camera unit writes into the stream | `src/cam_tag.*` |
| the head unit's hardware decoder | `car/decoder.*`, over `vendor/waze-on-cluster/decoder_msdk.*` |
| which camera a *decoded* picture is from, or that it is not to be shown | `src/picker.*` |
| the part of the picture that goes into the box, scaled and turned over, its soft edges and its sides dimmed when asked for | `src/cut.*` |
| all of it together: the ask and its lease, when to decode, when to take the picture away | `src/sidecam.*` |
| the picture and the black ground under it on the cluster, coming and going softly, through `cluster-render` | `car/screen.*` |
| the app's asks and the state it gets back, one JSON object per line on a unix socket | `src/ask.*`, `car/port.*` |
| the program itself, and the watch over it | `car/program.*`, `car/main.cpp` |

`vendor/` is Robert Nisipeanu's work, from Waze on Cluster and from the cluster renderer (`NOTICE`).

## Exactly what the camera sent, or nothing

All cameras share one stream. The mistake that matters is the picture of the wrong one: the driver would see an empty
lane that is not the one beside the car. An old piece in the right one is as bad, for it may be from before the car came
up. Three things can cause them, and all are ruled out rather than made unlikely:

- **The decoder gives a picture out later than its unit went in.** The tag of the last unit is then another picture's.
  The program counts the units, and where the count may be off, every unit the picture could be from has to name the same
  camera.
- **Packets get lost.** The decoder fills the holes from a picture before, and every later picture copies from that one.
  So after a loss nothing is shown until the stream's next whole start (an IDR picture), or the next picture that refers to
  no other at all and brings its own parameter sets. A G05's camera unit sends only such ones, and never an IDR picture.
- **New parameter sets get lost.** A picture decoded with the old ones need not look broken: it may only have the wrong
  colours. So after a loss a start counts only when it brings its parameter sets along. They come first in it, so such a
  start has not lost its own beginning either.

A picture older than 0.4 s is taken away, and so is one the app has not asked for again within its lease (1.5 s).

Nothing is decoded while nothing is asked. The units since the last fresh start are kept instead, so the first picture
comes with the next unit and not with the next fresh start.

## When something goes wrong

- **The processor is too slow.** Units that have waited more than 50 ms, and those that come while the renderer has not
  taken the last picture yet, are only decoded. The rate drops, the pictures stay fresh.
- **All of the picture moves.** The renderer sends the cluster 5.5 MB a second at most, for all its programs together. It
  sends only what has changed in a picture: in the test with a scene that mostly stands still, as at a traffic light, about
  30 a second got through exactly. A whole picture of the map's size takes 0.8 MB, or 0.26 MB in coarser colours, so with a
  stream in which everything moves it was about 22 a second, all of them coarser. While driving most of a side camera's
  picture moves: how near a real road comes to the second case, only a car can tell. It takes all of the 5.5 MB then, and what
  other programs draw on the cluster at the same time has to share them.
- **The navigation's map is on the head-up display too.** The display has room for two programs' videos, and this one is the
  third. The renderer then draws the map and the picture on the cluster as one, every time whole and in coarser colours:
  again about 22 pictures a second, and the first one comes after 0.5 to 1.1 s instead of less than 0.1 s. The head-up
  display has a share of the line of its own, so its map goes on.
- **The program hangs**, in the decoder's driver for example. A thread of its own notices after 1.2 s, ends the connection
  to the renderer, which takes everything of it off the cluster, and ends the program. systemd starts it again.
- **The renderer goes away or refuses.** The app is told why, and the next picture tries again.
- **Nobody needs it.** Without an app for a minute the program ends. The app's next connection starts it.

## Tests

```bash
make -j8 test
```

| test | what it checks |
|---|---|
| `unit_test` | the parts in `src/` |
| `port_test` | the socket, with apps that send nonsense, lines without an end, or never read |
| `screen_test` | the two layers on the cluster, with a renderer that refuses, goes away, or has no room |
| `decoder_test` | the hardware decoder's part, with a stand-in for its library |
| `stream_test` | the whole way on real H.264, with lost packets |

`stream_test` needs ffmpeg with x264 and its libraries (`brew install ffmpeg pkg-config`) and is left out without them.
Streams of a left and a right camera, alone and in turn, are sent as RTP packets, and some of those are lost. Every picture
that would go on the cluster is compared, to the last pixel, with what a plain decoder makes of the same stream without
losses.

- Before, over and after a start of the stream every way to lose up to 12 packets in a row is tried, one after another:
  losses at random easily miss the worst ones. One of the streams goes on with other parameter sets there.
- Then packets are lost all the time, one by one and in bursts, with time stamps and markers of different kinds.

All run with the address and undefined-behaviour sanitizers and take about a minute.
`build/stream_test run build/streams 480` tries 480 ways of losing packets on each stream instead of 24.

**The whole program**, at its real speed, between the real cluster renderer, a navigation that draws like Waze, a camera
unit that sends 30 pictures a second, and the app:

```bash
make -j4 program RENDERER=<cluster-render's host_service>
```

Its scenes: a picture comes and goes; the signal stays on (20 seconds, or as many as `STEADY` says) and it is one picture
from the first to the last; the other side is asked; the app hangs or ends; the video stops; the cluster's display or the
renderer goes away; the decoder hangs; the processor is too slow; all of the picture moves; the map is on the head-up display
too; a sample of the stream.
`host_service` comes from `make build/host/host_service` in `native/cluster-render` of
[idrive-apps](https://github.com/robertnisipeanu/idrive-apps). The streams have to be there first (`make streams`).

## The head unit's program

```bash
make package
```

This builds it in a container with the compiler and the C library of the head unit's age (Ubuntu 18.04, `docker/`),
checks that the head unit can load it (`docker/check.sh`: its loader, its libraries, every name and version taken from them,
no timed waits that its clock can hang), and puts it into `package/`, which is what the Store installs. The same sources
always give the same file, to the last byte.

```bash
make car-test RENDERER_SRC=<cluster-render's folder>
```

This takes that very file through all the scenes above, in the container, with stand-ins only for the media bus and for the
decoder's library (`ONLY=picture` for one scene).

## By hand, in the car

The log, and one ask as the app would send it:

```bash
journalctl -u turncamera-video -f
```

```bash
/var/opt/turncamera-video/current/turncamera-video ask '{"op":"hello","v":1,"app":"hand"}' 5
```

It prints the state for five seconds: what comes over the bus, from which camera, and what is wrong.

The tag's layout was read from a released program and then found the same in recordings of one G05. On another car, first
take a short sample of the stream, standing still. The camera unit sends only what it is asked for, so first press *Left
camera* on the app's page, and then, within the 20 seconds that test lasts:

```bash
/var/opt/turncamera-video/current/turncamera-video ask '{"op":"sample","secs":10}' 12
```

It goes to `/run/turncamera-video/stream.h264` (32 MB at most, gone with the next start of the head unit). The next sample
replaces it, so copy it away first. Then the same with *Right camera*, and once more with the setting *Ready for the whole
drive (quicker)*, which asks for both cameras in one stream.

The samples tell whether the tag is right, whether every fresh start of the stream brings its parameter sets, and how often
there is one. That is how long the picture is gone after a loss; a stream that never starts afresh would show nothing.

## Licence

GPL-3.0-or-later (`COPYING`). Where the parts come from: `NOTICE`.
