// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The program: the camera unit's stream in, a side camera's picture on the
 * cluster for as long as the app asks for it, states back to the app.
 *
 *   turncamera-video                     as its systemd service runs it
 *   turncamera-video ask '<line>' [<s>]  one ask by hand (ask.h), then the states for <s> seconds (3)
 *   turncamera-video --version
 *
 * It starts with the app's first connection (its socket unit) and ends a
 * minute after the last one, so without the app there is nothing of it. One
 * thread does the work and never waits for anything but poll(); the bus
 * library's own thread hands packets over (stream.h), and a third one watches
 * the first: one that hangs with a picture on the cluster is ended with it.
 *
 * The decoder is given, so that the tests run all the rest on a computer. */
#ifndef SIDECAM_CAR_PROGRAM_H
#define SIDECAM_CAR_PROGRAM_H

#include "sidecam.h"

namespace sidecam {

int run_program(VideoDecoder &decoder, int argc, char **argv);

}  // namespace sidecam

#endif
