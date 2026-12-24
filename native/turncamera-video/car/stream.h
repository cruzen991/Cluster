// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The camera unit's video stream on the head unit's media bus, joined as one
 * more receiver beside BMW's own: nothing is sent, and theirs see no
 * difference. The packets come on the bus library's thread; they wait here for
 * the program's. */
#ifndef SIDECAM_CAR_STREAM_H
#define SIDECAM_CAR_STREAM_H

#include <stddef.h>
#include <stdint.h>
#include <functional>
#include <string>

#include "avb_source.h"
#include "packet_queue.h"

namespace sidecam {

class CarStream {
public:
    static const size_t kPackets = 8192, kBytes = 8u << 20;     /* waiting; past that the oldest go */

    CarStream();
    ~CarStream();
    CarStream(const CarStream &) = delete;
    CarStream &operator=(const CarStream &) = delete;

    bool join(const std::string &stream, std::string *err);
    void leave();
    bool joined() const { return joined_; }

    /* Readable once a picture's packets are there, or many. */
    int fd() const { return pipe_[0]; }
    /* The packets waiting, oldest first, with how long each has waited, until each says false. */
    void take(const std::function<bool(const uint8_t *, size_t, int64_t waited_ms)> &each);
    /* It said false, and there may be more: fd() does not tell of them again. */
    bool left() const { return left_; }

private:
    void arrived(const uint8_t *p, size_t n);       /* on the bus library's thread */

    woc::PacketQueue queue_;
    woc::PacketQueue::Packet packet_;
    int pipe_[2];
    bool joined_ = false, left_ = false;
    uint32_t stamp_ = 0;                            /* the bus library's thread only */
    unsigned quiet_ = 0;
    woc::AvbSource source_;                         /* last: it goes first, and its thread with it */
};

}  // namespace sidecam

#endif
