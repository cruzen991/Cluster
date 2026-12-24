// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The head unit's H.264 decoder (Intel's Media SDK on its GPU) as the
 * VideoDecoder sidecam.h asks for. The work is done by waze-on-cluster's
 * decoder (vendor/waze-on-cluster/decoder_msdk.h), as it is.
 *
 * Opened with the first unit fed, and again after close(). Where it cannot be
 * opened, every unit fails with the reason and it is tried again only after
 * kRetryMs: it would otherwise be thirty times a second. */
#ifndef SIDECAM_CAR_DECODER_H
#define SIDECAM_CAR_DECODER_H

#include <stdint.h>
#include <string>

#include "decoder_msdk.h"
#include "sidecam.h"

namespace sidecam {

class CarDecoder : public VideoDecoder {
public:
    static const int64_t kRetryMs = 5000;

    explicit CarDecoder(const std::string &device = "/dev/dri/renderD128", int64_t retry_ms = kRetryMs)
        : device_(device), retry_ms_(retry_ms) {}
    const char *name() const override { return open_ ? "msdk" : ""; }
    bool feed(const uint8_t *au, size_t size, bool picture, const Sink &sink, std::string *err) override;
    void reset() override;
    void close() override;

private:
    std::string device_, why_;
    int64_t retry_ms_;
    woc::Decoder decoder_;
    bool open_ = false, failed_ = false;
    int64_t tried_ms_ = 0;
    unsigned flags_ = 0;             /* the last damage it told of */
};

}  // namespace sidecam

#endif
