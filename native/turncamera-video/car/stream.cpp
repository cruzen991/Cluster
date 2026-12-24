// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "stream.h"

#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <unistd.h>
#include <stdexcept>

namespace sidecam {

CarStream::CarStream() : queue_(kPackets, kBytes)
{
    if (pipe(pipe_) != 0)
        throw std::runtime_error(std::string("pipe: ") + strerror(errno));
    for (const int fd : pipe_) {
        fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
        fcntl(fd, F_SETFD, FD_CLOEXEC);
    }
}

CarStream::~CarStream()
{
    source_.stop();
    close(pipe_[0]);
    close(pipe_[1]);
}

void CarStream::arrived(const uint8_t *p, size_t n)
{
    /* A picture is whole with its packet that has the marker, and at the
     * latest with the first one of the next picture. */
    bool wake = false;
    if (n >= 12) {
        const uint32_t stamp = (uint32_t)p[4] << 24 | (uint32_t)p[5] << 16 | (uint32_t)p[6] << 8 | p[7];
        wake = (p[1] & 0x80) || stamp != stamp_;
        stamp_ = stamp;
    }
    queue_.push(p, n, 0);
    if (!wake && ++quiet_ < 64)
        return;
    quiet_ = 0;
    const char c = 1;
    const ssize_t done = write(pipe_[1], &c, 1);    /* full: it is readable already */
    (void)done;
}

bool CarStream::join(const std::string &stream, std::string *err)
{
    if (joined_)
        return true;
    joined_ = source_.start(stream, [this](const uint8_t *p, size_t n) { arrived(p, n); }, err);
    return joined_;
}

void CarStream::leave()
{
    if (!joined_)
        return;
    source_.stop();
    joined_ = false;
    take([](const uint8_t *, size_t, int64_t) { return true; });
}

void CarStream::take(const std::function<bool(const uint8_t *, size_t, int64_t)> &each)
{
    char b[256];
    while (read(pipe_[0], b, sizeof b) == (ssize_t)sizeof b) {}
    left_ = false;
    while (!left_ && queue_.try_pop(&packet_))
        left_ = !each(packet_.data.data(), packet_.data.size(), packet_.waited_us / 1000);
}

}  // namespace sidecam
