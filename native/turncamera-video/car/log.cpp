// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "log.h"

#include <stdarg.h>
#include <stdio.h>
#include <unistd.h>
#include <mutex>

namespace sidecam {

void log_line(char level, const char *fmt, ...)
{
    static std::mutex mutex;
    static int64_t since = 0;
    static unsigned lines = 0;
    char b[600];
    int n = snprintf(b, sizeof b, "%c ", level);
    va_list ap;
    va_start(ap, fmt);
    const int m = vsnprintf(b + n, sizeof b - (size_t)n - 1, fmt, ap);
    va_end(ap);
    if (m < 0)
        return;
    n += m < (int)sizeof b - n - 2 ? m : (int)sizeof b - n - 2;
    b[n++] = '\n';

    std::lock_guard<std::mutex> lock(mutex);
    const int64_t now = clock_ms();
    if (!lines || now - since >= kLogSpanMs) {
        if (lines > kLogLines)
            fprintf(stderr, "W %u lines left out\n", lines - kLogLines);
        since = now;
        lines = 0;
    }
    if (++lines > kLogLines)
        return;
    const ssize_t done = write(2, b, (size_t)n);
    (void)done;
}

}  // namespace sidecam
