// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* What the camera unit does to its pictures on their way out, for the tests:
 * a tag before each that says which camera it is from, and the whole of it in
 * RTP packets. */
#ifndef SIDECAM_CAMERA_H
#define SIDECAM_CAMERA_H

#include <stdint.h>
#include <algorithm>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>
#include <vector>

#include "cam_tag.h"
#include "check.h"
#include "nal_reader.h"

using Bytes = std::vector<uint8_t>;

/* The access units of a file of H.264. */
inline std::vector<Bytes> units_of(const std::string &file)
{
    std::ifstream f(file, std::ios::binary);
    const Bytes all((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    CHECK(!all.empty());
    woc::NalReader r;
    std::vector<Bytes> out;
    const woc::NalReader::Sink sink = [&](const woc::AccessUnit &au) { out.emplace_back(au.data, au.data + au.size); };
    r.push(all.data(), all.size(), false, sink);
    r.flush(sink);
    return out;
}

/* A unit's NAL units, the tag of this view before its picture. */
inline std::vector<Bytes> tagged(const Bytes &a, uint8_t view)
{
    std::vector<Bytes> nals;
    bool done = false;
    for (size_t p = 0; p + 4 < a.size();) {
        size_t e = p + 4;
        while (e < a.size() && !(e + 4 <= a.size() && a[e] == 0 && a[e + 1] == 0 && a[e + 2] == 0 && a[e + 3] == 1))
            e++;
        const Bytes nal(a.begin() + (long)p + 4, a.begin() + (long)e);
        const unsigned type = nal[0] & 0x1f;
        if (!done && type >= 1 && type <= 5) {
            uint8_t t[32];
            const size_t n = sidecam::write_tag(t, 51, view);
            nals.emplace_back(t, t + n);
            done = true;
        }
        nals.push_back(nal);
        p = e;
    }
    return nals;
}

/* What goes in each packet; last: the picture's last one. */
inline void payloads(const std::vector<Bytes> &nals, const std::function<void(const Bytes &payload, bool last)> &each)
{
    const size_t kMtu = 900;
    for (size_t n = 0; n < nals.size(); n++) {
        const Bytes &nal = nals[n];
        const bool last = n + 1 == nals.size();
        if (nal.size() <= kMtu) {
            each(nal, last);
            continue;
        }
        for (size_t at = 1; at < nal.size(); at += kMtu) {
            const size_t len = std::min(kMtu, nal.size() - at);
            const bool end = at + len == nal.size();
            Bytes f = {(uint8_t)((nal[0] & 0xe0) | 28), (uint8_t)((at == 1 ? 0x80 : 0) | (end ? 0x40 : 0) | (nal[0] & 0x1f))};
            f.insert(f.end(), nal.begin() + (long)at, nal.begin() + (long)(at + len));
            each(f, last && end);
        }
    }
}

inline Bytes rtp(const Bytes &payload, bool marker, uint16_t seq, uint32_t ts)
{
    Bytes p = {0x80, (uint8_t)(marker ? 0xe0 : 0x60), (uint8_t)(seq >> 8), (uint8_t)seq, (uint8_t)(ts >> 24),
               (uint8_t)(ts >> 16), (uint8_t)(ts >> 8), (uint8_t)ts, 1, 2, 3, 4};
    p.insert(p.end(), payload.begin(), payload.end());
    return p;
}

#endif
