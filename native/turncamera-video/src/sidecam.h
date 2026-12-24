// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The whole way of a picture, from the camera unit's RTP packets to the box on
 * the cluster, without the car's own parts: the decoder and the screen are
 * given (main.cpp has the unit's; the tests have others).
 *
 *   Sidecam s(decoder, screen);
 *   s.datagram(pkt, len, came, now);   each packet of the stream, and when it came
 *   s.show(what, now_ms);              the app asks, and renews its ask
 *   s.hide();                          the app is done
 *   s.tick(now_ms);                    at least ten times a second
 *
 * What it keeps to:
 *  - only a picture certainly from the asked side, exactly as the camera sent
 *    it, is shown (picker.h), and only for kFreshMs from when its packets
 *    came: with no newer one by then it is taken away, so a stopped stream
 *    never leaves an old view;
 *  - another side or another place takes the old picture away at once;
 *  - an ask holds for its lease: an app that is gone takes nothing away, so
 *    this does;
 *  - nothing is decoded while nothing is asked. The units since the last one
 *    that decoding can start at are kept instead, so that an ask has its
 *    picture with the next unit, not with the next start of the stream.
 *
 * Every method from one thread. */
#ifndef SIDECAM_SIDECAM_H
#define SIDECAM_SIDECAM_H

#include <stddef.h>
#include <stdint.h>
#include <deque>
#include <functional>
#include <string>
#include <vector>

#include "cam_tag.h"
#include "cut.h"
#include "nal_reader.h"
#include "picker.h"
#include "rtp_h264.h"
#include "sps_info.h"

namespace sidecam {

struct Box {
    int x = 0, y = 0;
    uint32_t w = 0, h = 0;       /* w a multiple of 4, h even */
    bool operator==(const Box &o) const { return x == o.x && y == o.y && w == o.w && h == o.h; }
};

struct Show {
    Camera camera = Camera::None;    /* Left or Right */
    Box box;
    Look look;
    Cut cut;
    int64_t lease_ms = 1500;
};

class VideoDecoder {
public:
    struct Picture {
        Planes planes;
        int held = -1;               /* units taken in after this picture's own; -1: not known */
        Picker::Damage damage = Picker::Whole;
        unsigned flags = 0;          /* of the damage, as the decoder says it: for the log */
    };
    using Sink = std::function<void(const Picture &)>;
    virtual ~VideoDecoder() {}
    virtual const char *name() const = 0;
    /* One whole access unit in Annex-B form. picture false: decoded for the
     * ones after it, its picture not wanted (no call of sink needed). False,
     * with *err, when it could not be decoded. */
    virtual bool feed(const uint8_t *au, size_t size, bool picture, const Sink &sink, std::string *err) = 0;
    /* Forgets everything; the next unit starts a sequence. */
    virtual void reset() = 0;
    /* Gives back what it holds of the machine; the next unit takes it again. */
    virtual void close() {}
};

class Screen {
public:
    virtual ~Screen() {}
    /* The picture (an atlas of box.w x box.h, cut.h) in the box, in place of
     * what was shown. It may take the buffer and leave another. */
    virtual void show(const Box &box, std::vector<uint8_t> *atlas) = 0;
    /* Away with it. soft: it may fade out, what it shows is still true;
     * else at once. */
    virtual void hide(bool soft) = 0;
};

class Sidecam {
public:
    static const int64_t kFreshMs = 400;
    static const int64_t kBehindMs = 50;            /* waited longer: only decoded, a newer one is on its way */
    static const size_t kKeepBytes = 8u << 20;      /* of the units since the last start */
    static const size_t kKeepUnits = 180;
    static const int kFailLimit = 10;               /* units in a row that could not be decoded */

    Sidecam(VideoDecoder &decoder, Screen &screen);

    /* busy: the screen still has its hands full with the last picture. */
    void datagram(const uint8_t *pkt, size_t len, int64_t came_ms, int64_t now_ms, bool busy = false);
    void show(const Show &what, int64_t now_ms);
    void hide();
    void tick(int64_t now_ms);

    /* Each whole access unit as it comes, whatever is asked (a sample of the
     * stream kept in a file). */
    std::function<void(const uint8_t *au, size_t size)> on_unit;

    struct Stats {
        uint64_t packets = 0, units = 0, starts = 0, gaps = 0;
        uint64_t thrown = 0;         /* pieces cut short, packets of a kind not known here */
        bool sets = false;           /* parameter sets came, and nothing was lost since */
        uint64_t decoded = 0, shown = 0, doubtful = 0, other = 0, old = 0;   /* pictures */
        uint64_t seen[6] = {0, 0, 0, 0, 0, 0};       /* units by Camera */
        Tag tag;                     /* the last one */
        bool alone = false;          /* the last one's picture refers to no other */
        unsigned flags = 0;          /* what the decoder last said of a damaged picture */
        uint32_t w = 0, h = 0;
        int64_t start_every_ms = -1; /* between the last two units decoding can start at */
        int64_t first_ms = -1;       /* from the last new ask to its first picture */
        const char *why = "";        /* the last doubt */
        std::string error;
    };
    const Stats &stats() const { return stats_; }
    bool showing() const { return shown_; }
    bool asked() const { return want_.camera != Camera::None; }

private:
    struct Unit {
        std::vector<uint8_t> bytes;
        AuInfo info;
    };
    void unit(const woc::AccessUnit &au);
    bool headers(const woc::AccessUnit &au, bool *other);   /* whether both parameter sets are in it, and are other ones than the last */
    void decode(const Unit &u, bool picture);
    void picture(const VideoDecoder::Picture &p);
    void take_away(bool soft);

    VideoDecoder &decoder_;
    Screen &screen_;
    woc::RtpH264 rtp_;
    woc::NalReader reader_;
    Picker picker_;
    Cutter cutter_;

    Show want_;
    int64_t asked_ms_ = 0, until_ms_ = 0, now_ = 0;
    int64_t came_ = 0;                              /* when the packet being taken in came */
    bool behind_ = false;                           /* its picture is not worth the time it takes */
    int64_t last_ms_ = 0;                           /* when the shown picture's did */
    bool shown_ = false, decoding_ = false;
    int failed_ = 0;

    uint8_t last_[6];                               /* the last packet's number and time stamp, once there is one */
    bool any_ = false;
    bool lost_ = false;                             /* something is missing since the last unit came out */
    bool known_ = false;                            /* nothing is since the last parameter sets */
    bool b_ = false;                                /* B pictures came: the decoder may start over at any parameter sets */
    std::deque<Unit> kept_;                         /* from the last start on; empty: none, or too much */
    size_t kept_bytes_ = 0;
    int64_t start_ms_ = -1;
    std::vector<uint8_t> sps_, pps_, atlas_;        /* the last of each, behind a start code */
    bool limited_ = true;
    Stats stats_;
};

}  // namespace sidecam

#endif
