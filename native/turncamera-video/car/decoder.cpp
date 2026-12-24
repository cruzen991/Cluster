// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "decoder.h"

#include "log.h"

namespace sidecam {

namespace {

/* Of MSDK's mfxFrameData::Corrupted, what concerns the pictures this one
 * refers to: MFX_CORRUPTION_REFERENCE_FRAME and MFX_CORRUPTION_REFERENCE_LIST. */
const unsigned kRefs = 0x10 | 0x20;

}  // namespace

bool CarDecoder::feed(const uint8_t *au, size_t size, bool picture, const Sink &sink, std::string *err)
{
    if (!open_) {
        const int64_t now = clock_ms();
        if (failed_ && now - tried_ms_ < retry_ms_) {
            *err = why_;
            return false;
        }
        tried_ms_ = now;
        /* every level as it is, and the picture at its own size */
        if (!decoder_.init(device_.c_str(), 0, 0, 0, true, &why_)) {
            if (!failed_)
                log_error("decoder: %s", why_.c_str());
            failed_ = true;
            *err = why_;
            return false;
        }
        log_info("decoder: open, %lld ms", (long long)(clock_ms() - now));
        open_ = true;
        failed_ = false;
    }
    /* It leaves out a picture equal to the last one; a car standing still
     * has those, and they are as good as any. */
    if (picture)
        decoder_.forget_last();
    return decoder_.feed(au, size, [&](const woc::VideoFrame &f) {
        if (!picture || !f.atlas)
            return;
        Picture p;
        p.planes = atlas_planes(f.atlas->data(), f.w, f.h);
        p.held = f.held;
        p.flags = f.corrupted;
        p.damage = !p.flags ? Picker::Whole : p.flags & ~kRefs ? Picker::Damaged : Picker::Refs;
        if (p.flags && p.flags != flags_) {
            flags_ = p.flags;
            log_warn("decoder: a picture came damaged, flags 0x%02x", p.flags);
        }
        sink(p);
    }, err, /*end_of_au*/true, picture);
}

void CarDecoder::reset()
{
    if (open_)
        decoder_.flush([](const woc::VideoFrame &) {});
}

void CarDecoder::close()
{
    if (!open_)
        return;
    decoder_.shutdown();
    open_ = false;
    log_info("decoder: closed");
}

}  // namespace sidecam
