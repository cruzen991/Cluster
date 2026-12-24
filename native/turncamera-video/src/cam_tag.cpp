// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "cam_tag.h"

#include <string.h>

namespace sidecam {

namespace {

const uint8_t kUuid[16] = {0xb6, 0x2c, 0x66, 0x63, 0x35, 0x62, 0x42, 0x6c, 0xfb, 0x62, 0x5e, 0xf1, 0x45, 0xd3, 0x41, 0x53};

Camera camera_of(uint8_t application, uint8_t view)
{
    if (application != 50 && application != 51)
        return Camera::None;
    switch (view) {
    case 1: case 5: return Camera::Front;
    case 2: case 6: return Camera::Rear;
    case 3: case 7: return Camera::Left;
    case 4: case 8: return Camera::Right;
    case 9: case 10: return Camera::Two;
    default: return Camera::None;
    }
}

/* A NAL unit's payload byte by byte, past emulation prevention bytes (the 3
 * of 00 00 03). */
class Rbsp {
public:
    Rbsp(const uint8_t *p, size_t n) : p_(p), n_(n) {}
    bool next(uint8_t *b)
    {
        if (i_ < n_ && zeros_ >= 2 && p_[i_] == 3) {
            i_++;
            zeros_ = 0;
        }
        if (i_ >= n_)
            return false;
        *b = p_[i_++];
        zeros_ = *b ? 0 : zeros_ + 1;
        return true;
    }
    size_t left() const { return n_ - i_; }

private:
    const uint8_t *p_;
    size_t n_, i_ = 0;
    unsigned zeros_ = 0;
};

/* payloadType and payloadSize: as many 0xff as needed, then the rest. */
bool number(Rbsp *r, size_t *v)
{
    *v = 0;
    uint8_t b;
    do {
        if (!r->next(&b))
            return false;
        *v += b;
    } while (b == 0xff);
    return true;
}

}  // namespace

const char *name_of(Camera c)
{
    switch (c) {
    case Camera::Front: return "front";
    case Camera::Rear: return "rear";
    case Camera::Left: return "left";
    case Camera::Right: return "right";
    case Camera::Two: return "two";
    case Camera::None: break;
    }
    return "none";
}

int parse_tags(const uint8_t *nal, size_t len, Tag *out)
{
    if (len < 2 || (nal[0] & 0x1f) != 6)
        return 0;
    Rbsp r(nal + 1, len - 1);
    int found = 0;
    /* A message is two bytes at least; what is left after the last one is
     * the trailing 0x80. */
    while (r.left() > 1) {
        size_t type, size;
        if (!number(&r, &type) || !number(&r, &size))
            return found;
        uint8_t head[20];
        size_t got = 0;
        for (size_t i = 0; i < size; i++) {
            uint8_t b;
            if (!r.next(&b))
                return found;   /* cut short: not a whole message */
            if (got < sizeof head)
                head[got++] = b;
        }
        if (type != 5 || size < sizeof head || memcmp(head, kUuid, sizeof kUuid) != 0)
            continue;
        memcpy(out->raw, head + 16, 4);
        out->camera = camera_of(head[17], head[19]);
        found++;
    }
    return found;
}

bool tag_of_au(const uint8_t *au, size_t size, Tag *out)
{
    *out = Tag();
    bool have = false;
    size_t i = 0;
    /* To the first start code, then from NAL unit to NAL unit. */
    auto start_code = [&](size_t from) {
        for (size_t k = from; k + 3 <= size; k++)
            if (au[k] == 0 && au[k + 1] == 0 && au[k + 2] == 1)
                return k;
        return size;
    };
    i = start_code(0);
    while (i + 3 < size) {
        const size_t begin = i + 3;
        if ((au[begin] & 0x1f) != 6) {
            /* Past a slice nothing belongs to this picture's front any more:
             * the slices are the bulk of it, not searched. */
            const unsigned type = au[begin] & 0x1f;
            if (type >= 1 && type <= 5)
                break;
            i = start_code(begin);
            continue;
        }
        const size_t end = start_code(begin);
        Tag t;
        const size_t len = end - begin;
        if (parse_tags(au + begin, len, &t) > 0) {
            if (have && t.camera != out->camera) {
                out->camera = Camera::None;
                return false;
            }
            *out = t;
            have = true;
        }
        i = end;
    }
    return have;
}

size_t write_tag(uint8_t *out, uint8_t application, uint8_t view)
{
    uint8_t body[2 + 20] = {5, 20};
    memcpy(body + 2, kUuid, 16);
    body[18] = 0;
    body[19] = application;
    body[20] = 50;
    body[21] = view;
    size_t n = 0;
    unsigned zeros = 0;
    out[n++] = 6;
    for (uint8_t b : body) {
        if (zeros >= 2 && b <= 3) {
            out[n++] = 3;
            zeros = 0;
        }
        out[n++] = b;
        zeros = b ? 0 : zeros + 1;
    }
    out[n++] = 0x80;
    return n;
}

}  // namespace sidecam
