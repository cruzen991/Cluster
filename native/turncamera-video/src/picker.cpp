// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "picker.h"

namespace sidecam {

void Picker::reset()
{
    count_ = 0;
    whole_ = false;
}

void Picker::fed(const AuInfo &au)
{
    whole_ = !au.lost && (au.key || whole_);
    Slot s;
    s.au = au;
    s.whole = whole_ || (au.alone && !au.lost);
    ring_[count_ % kRing] = s;
    count_++;
}

/* Unit `from` is damaged, and with it all that came after it, up to a whole
 * IDR, but those that refer to nothing. */
void Picker::damaged(uint64_t from)
{
    for (uint64_t n = from; n < count_; n++) {
        Slot &s = ring_[n % kRing];
        if (n > from && s.au.key && !s.au.lost)
            return;
        s.whole = n > from && s.au.alone && !s.au.lost;
    }
    whole_ = false;
}

void Picker::failed()
{
    if (count_ > 0)
        damaged(count_ - 1);
}

Picker::Match Picker::frame(int held, Damage damage)
{
    Match m;
    if (count_ == 0 || held < 0 || held > kMaxHeld) {
        m.why = "not matched to its access unit";
        return m;
    }
    const uint64_t now = count_ - 1;
    /* The oldest unit it could be from. */
    const uint64_t back = (uint64_t)held + (held > 0 ? 2 : 0) + (at(now).au.sps ? 1 : 0);
    const uint64_t own = now - ((uint64_t)held < now ? (uint64_t)held : now);
    const uint64_t oldest = back < now ? now - back : 0;
    bool alone = true;
    for (uint64_t n = oldest; n <= now; n++)
        alone = alone && at(n).au.alone;
    if (damage == Damaged || (damage == Refs && !alone)) {
        damaged(oldest);
        m.why = "the decoder says it is damaged";
        return m;
    }
    const Camera c = at(own).au.camera;
    if (c == Camera::None) {
        m.why = "no camera named";
        return m;
    }
    for (uint64_t n = oldest; n <= now; n++) {
        if (at(n).au.camera != c) {
            m.why = "from one of two cameras";
            return m;
        }
        if (!at(n).whole) {
            m.why = "something missing since the last whole start";
            return m;
        }
    }
    m.camera = c;
    m.at_ms = at(oldest).au.at_ms;
    return m;
}

}  // namespace sidecam
