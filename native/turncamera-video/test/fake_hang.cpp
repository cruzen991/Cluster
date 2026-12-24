// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The pretend decoder library with trouble.h in the step that makes a
 * picture ready: linked into it, for the test of the program for the car. */
#include "fake_msdk.h"
#include "trouble.h"

namespace {
struct Set {
    Set()
    {
        fake_msdk::on_sync = [](bool vpp) {
            if (vpp)
                test_trouble();
        };
    }
} set;
}  // namespace
