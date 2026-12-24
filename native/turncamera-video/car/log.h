// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The program's log: lines to stderr, which the head unit's journal keeps.
 * At most kLines in kSpan, then how many were left out: something that fails
 * thirty times a second does not fill it. From any thread. */
#ifndef SIDECAM_LOG_H
#define SIDECAM_LOG_H

#include <stdint.h>
#include <time.h>

namespace sidecam {

static const unsigned kLogLines = 60;
static const int64_t kLogSpanMs = 60000;

void log_line(char level, const char *fmt, ...) __attribute__((format(printf, 2, 3)));

/* Since the machine started, milliseconds. */
inline int64_t clock_ms()
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

}  // namespace sidecam

#define log_error(...) ::sidecam::log_line('E', __VA_ARGS__)
#define log_warn(...) ::sidecam::log_line('W', __VA_ARGS__)
#define log_info(...) ::sidecam::log_line('I', __VA_ARGS__)

#endif
