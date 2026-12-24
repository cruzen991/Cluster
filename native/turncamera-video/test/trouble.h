// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* What a driver or a slow processor can do to a picture on its way, when the
 * test asks for it: it never comes back while the file "hang" is in the
 * program's folder, and takes 60 ms while the file "slow" is. */
#ifndef SIDECAM_TROUBLE_H
#define SIDECAM_TROUBLE_H

#include <poll.h>
#include <unistd.h>

inline void test_trouble()
{
    while (access("hang", F_OK) == 0)
        poll(nullptr, 0, 20);
    if (access("slow", F_OK) == 0)
        poll(nullptr, 0, 60);
}

#endif
