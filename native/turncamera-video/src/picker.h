// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* Which camera a decoded picture shows, or that it is not to be shown.
 *
 * The tag (cam_tag.h) sits on the access unit; the picture comes out of the
 * decoder later. A picture given to the wrong side would show the driver an
 * empty lane that is not the one beside the car. So a picture counts only
 * when it is certainly this camera's, and exactly what the camera sent:
 *
 *  - the decoder says how many access units it took in after the picture's
 *    own (held). With none, the picture is that of the unit just given. With
 *    some, and where a unit may have gone uncounted (a new sequence, which
 *    the decoder empties itself for), every unit it could be from must name
 *    the same camera;
 *  - after lost packets nothing counts until the next whole IDR picture. The
 *    decoder fills the holes from a picture before, and every later picture
 *    copies from that one. What shows through is the past, without the car
 *    that has come up since, or the other camera's view where both are in
 *    one stream. Not even which camera it was can be told then: the tag may
 *    be what got lost, or be left over from a picture that got lost;
 *  - but a picture that copies from no other (alone) is whole when its own
 *    unit is, whatever came before it. A G05's camera unit sends only such
 *    ones, each with its parameter sets, and never an IDR picture. What comes
 *    after one may still copy from before it: for that it is no start. */
#ifndef SIDECAM_PICKER_H
#define SIDECAM_PICKER_H

#include <stdint.h>

#include "cam_tag.h"

namespace sidecam {

struct AuInfo {
    Camera camera = Camera::None;
    bool key = false;        /* an IDR picture: nothing after it refers to what was before */
    bool alone = false;      /* it refers to nothing itself, and brings the parameter sets it needs */
    bool sps = false;        /* a new sequence may start with it */
    bool lost = false;       /* packets are missing in it, or may be, or the parameter sets it needs */
    int64_t at_ms = 0;       /* when its last packet came */
};

class Picker {
public:
    static const int kRing = 64;
    static const int kMaxHeld = 8;      /* later than this: not matched at all */

    /* The decoder starts over: nothing it gives out refers to what was fed
     * before. */
    void reset();

    /* The access unit that is given to the decoder now, before its pictures
     * come out. */
    void fed(const AuInfo &au);

    /* The unit given last could not be decoded: as if packets were missing. */
    void failed();

    /* What the decoder says of a picture that came out: damaged itself, or
     * only what it refers to (Refs), which is nothing to one that stands alone. */
    enum Damage { Whole, Refs, Damaged };

    /* The picture that came out, and when its access unit arrived. */
    struct Match {
        Camera camera = Camera::None;
        int64_t at_ms = 0;
        const char *why = "";           /* for a None: what was in doubt */
    };
    Match frame(int held, Damage damage);

private:
    struct Slot {
        AuInfo au;
        bool whole = false;             /* it, and all it may refer to: every unit before it, back to an IDR */
    };
    const Slot &at(uint64_t n) const { return ring_[n % kRing]; }
    void damaged(uint64_t from);

    Slot ring_[kRing];
    uint64_t count_ = 0;                /* units fed since reset() */
    bool whole_ = false;                /* every one since an IDR: one that refers to them is whole too */
};

}  // namespace sidecam

#endif
