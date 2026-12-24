// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "sidecam.h"

#include <string.h>

#include "bit_reader.h"

namespace sidecam {

namespace {

/* The next NAL unit's start code, from `from` on. The reader puts each behind
 * 00 00 00 01, which is nowhere else in it. */
size_t next_nal(const woc::AccessUnit &au, size_t from)
{
    for (size_t k = from; k + 4 <= au.size; k++) {
        const void *one = memchr(au.data + k + 3, 1, au.size - k - 3);
        if (!one)
            break;
        k = (size_t)((const uint8_t *)one - au.data) - 3;
        if (au.data[k] == 0 && au.data[k + 1] == 0 && au.data[k + 2] == 0)
            return k;
    }
    return au.size;
}

/* Whether the picture is made of nothing but itself: all of its slices I
 * slices. */
bool only_itself(const woc::AccessUnit &au)
{
    bool some = false;
    for (size_t i = 0; i + 4 < au.size; i = next_nal(au, i + 4)) {
        const unsigned type = au.data[i + 4] & 0x1f;
        if (type < 1 || type > 5)
            continue;
        woc::Bits bits(au.data + i + 5, au.size - i - 5);
        uint32_t first_mb, slice_type;
        if ((type != 1 && type != 5) || !bits.ue(&first_mb) || !bits.ue(&slice_type) || slice_type % 5 != 2)
            return false;
        some = true;
    }
    return some;
}

}  // namespace

Sidecam::Sidecam(VideoDecoder &decoder, Screen &screen) : decoder_(decoder), screen_(screen)
{
    /* Packets are missing, perhaps in the unit that comes out next. That they
     * reach into the one after it shows there: unit(), known_. */
    rtp_.on_gap = [this](const woc::RtpH264::Gap &) {
        stats_.gaps++;
        lost_ = true;
    };
}

void Sidecam::datagram(const uint8_t *pkt, size_t len, int64_t came_ms, int64_t now_ms, bool busy)
{
    now_ = now_ms;
    came_ = came_ms;
    behind_ = busy || now_ms - came_ms > kBehindMs;
    stats_.packets++;
    if (len >= 12) {
        if (any_ && !memcmp(last_, pkt + 2, sizeof last_))
            return;                  /* the same one again: no harm */
        memcpy(last_, pkt + 2, sizeof last_);
        any_ = true;
    }
    const woc::NalReader::Sink whole = [this](const woc::AccessUnit &au) { unit(au); };
    rtp_.push(pkt, len, [&](const uint8_t *nal, size_t n, bool end_of_au) {
        if (n)
            reader_.push_nal(nal, n, whole);
        if (end_of_au)
            reader_.end_au(whole);
    });
}

/* What comes before the picture: the parameter sets, remembered. */
bool Sidecam::headers(const woc::AccessUnit &au, bool *other)
{
    bool sps = false, pps = false;
    const auto keep = [&](std::vector<uint8_t> *last, size_t from, size_t end) {
        if (last->size() == end - from && !memcmp(last->data(), au.data + from, end - from))
            return;
        last->assign(au.data + from, au.data + end);
        *other = true;
    };
    for (size_t i = 0, end; i + 4 < au.size; i = end) {
        const unsigned type = au.data[i + 4] & 0x1f;
        if (type >= 1 && type <= 5)
            break;
        end = next_nal(au, i + 4);
        if (type == 7) {
            woc::SpsInfo s;
            if (woc::parse_sps(au.data + i + 4, end - i - 4, &s)) {
                keep(&sps_, i, end);
                stats_.w = s.width;
                stats_.h = s.height;
                limited_ = !s.full_range;
                sps = true;
            }
        } else if (type == 8) {
            keep(&pps_, i, end);
            pps = true;
        }
    }
    return sps && pps;
}

void Sidecam::unit(const woc::AccessUnit &au)
{
    stats_.units++;
    if (on_unit)
        on_unit(au.data, au.size);

    /* Missing without a number missing: a slice the sender cut short, or a
     * packet of a kind not known here. */
    const uint64_t thrown = rtp_.stats().dropped + rtp_.stats().bad;
    lost_ = lost_ || thrown != stats_.thrown;
    stats_.thrown = thrown;

    Unit u;
    u.info.at_ms = came_;
    u.info.key = au.idr;
    Tag tag;
    tag_of_au(au.data, au.size, &tag);
    u.info.camera = tag.camera;
    stats_.tag = tag;
    stats_.seen[(size_t)tag.camera]++;

    /* After a loss nothing counts until a unit that brings the parameter sets
     * itself. The lost packets may have had new ones, and a picture decoded
     * with the old ones need not look broken. And they come before a start's
     * slices: a start that has them has not lost its beginning, to the same
     * loss or because the stream was joined in the middle of it. */
    bool other = false;
    const bool sets = headers(au, &other);
    known_ = !lost_ && (sets || known_);
    lost_ = false;
    u.info.lost = !known_;
    stats_.sets = known_;
    u.info.alone = sets && only_itself(au);
    stats_.alone = u.info.alone;
    /* Where the decoder may start over, and give out first what it still
     * holds: not at the same parameter sets once more, which a G05's camera
     * unit sends with every picture. */
    b_ = b_ || au.b;
    u.info.sps = au.idr || other || (au.sps && b_);
    const bool start = au.idr || au.sps;
    if (start) {
        stats_.starts++;
        if (start_ms_ >= 0)
            stats_.start_every_ms = came_ - start_ms_;
        start_ms_ = came_;
        kept_.clear();
        kept_bytes_ = 0;
        if (!sets && !sps_.empty() && !pps_.empty()) {    /* parameter sets sent only once, earlier */
            if (!au.sps)
                u.bytes.insert(u.bytes.end(), sps_.begin(), sps_.end());
            u.bytes.insert(u.bytes.end(), pps_.begin(), pps_.end());
        }
    }
    u.bytes.insert(u.bytes.end(), au.data, au.data + au.size);

    /* Kept from a start on, for the next ask; too much: not until the next
     * start. */
    const bool keep = start || !kept_.empty();
    if (keep) {
        kept_bytes_ += u.bytes.size();
        kept_.push_back(std::move(u));
        if (kept_bytes_ > kKeepBytes || kept_.size() > kKeepUnits) {
            Unit last = std::move(kept_.back());
            kept_.clear();
            kept_bytes_ = 0;
            if (asked() && decoding_)
                decode(last, !behind_);
            return;
        }
    }
    if (!asked())
        return;
    if (decoding_) {
        decode(keep ? kept_.back() : u, !behind_);
        return;
    }
    if (!keep)
        return;                  /* decoding cannot start here */
    /* Everything since the last start, only the newest for its picture. */
    decoder_.reset();
    picker_.reset();
    decoding_ = true;
    for (size_t i = 0; i < kept_.size() && decoding_; i++)
        decode(kept_[i], i + 1 == kept_.size() && !behind_);
}

void Sidecam::decode(const Unit &u, bool wanted)
{
    picker_.fed(u.info);
    std::string err;
    const bool ok = decoder_.feed(u.bytes.data(), u.bytes.size(), wanted, [&](const VideoDecoder::Picture &p) {
        stats_.decoded++;
        if (wanted)
            picture(p);
    }, &err);
    if (ok) {
        failed_ = 0;
        return;
    }
    stats_.error = err;
    picker_.failed();
    if (++failed_ >= kFailLimit) {
        failed_ = 0;
        decoding_ = false;       /* from the next start on */
        kept_.clear();
        kept_bytes_ = 0;
    }
}

void Sidecam::picture(const VideoDecoder::Picture &p)
{
    if (p.damage != Picker::Whole)
        stats_.flags = p.flags;
    const Picker::Match m = picker_.frame(p.held, p.damage);
    if (m.camera == Camera::None) {
        stats_.doubtful++;
        stats_.why = m.why;
        return;
    }
    if (m.camera != want_.camera) {
        stats_.other++;
        return;
    }
    if (now_ - m.at_ms > kFreshMs) {
        stats_.old++;
        return;
    }
    Part part;
    if (!part_of(p.planes.w, p.planes.h, want_.box.w, want_.box.h, want_.camera, want_.cut, &part))
        return;
    cutter_.cut(p.planes, part, want_.cut.mirror, limited_, want_.box.w, want_.box.h, want_.look, &atlas_);
    screen_.show(want_.box, &atlas_);
    if (stats_.first_ms < 0)
        stats_.first_ms = now_ - asked_ms_;
    stats_.shown++;
    stats_.error.clear();
    shown_ = true;
    last_ms_ = m.at_ms;
}

void Sidecam::take_away(bool soft)
{
    if (shown_)
        screen_.hide(soft);
    shown_ = false;
}

void Sidecam::show(const Show &what, int64_t now_ms)
{
    now_ = now_ms;
    if (what.camera != Camera::Left && what.camera != Camera::Right) {
        hide();
        return;
    }
    const bool other = what.camera != want_.camera;
    if (other || !(what.box == want_.box))
        take_away(false);            /* never one side's picture in the other's place */
    if (other) {
        asked_ms_ = now_ms;
        stats_.first_ms = -1;
    }
    want_ = what;
    until_ms_ = now_ms + what.lease_ms;
}

void Sidecam::hide()
{
    take_away(true);
    want_ = Show();
    decoding_ = false;
}

void Sidecam::tick(int64_t now_ms)
{
    now_ = now_ms;
    if (asked() && now_ms > until_ms_)
        hide();
    if (shown_ && now_ms - last_ms_ > kFreshMs)
        take_away(false);
}

}  // namespace sidecam
