// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "cut.h"

#include <string.h>
#include <algorithm>
#include <cmath>

namespace sidecam {

namespace {

struct Levels {
    uint8_t y[256], c[256], same[256];
    Levels()
    {
        for (int i = 0; i < 256; i++) {
            const int yy = ((i - 16) * 255 + 109) / 219, cc = ((i - 128) * 255) / 224 + 128;
            y[i] = (uint8_t)std::min(255, std::max(0, i < 16 ? 0 : yy));
            c[i] = (uint8_t)std::min(255, std::max(0, cc));
            same[i] = (uint8_t)i;
        }
    }
};
const Levels kLevels;

uint32_t even(uint64_t v) { return (uint32_t)(v & ~(uint64_t)1); }

}  // namespace

Planes atlas_planes(const uint8_t *atlas, uint32_t w, uint32_t h)
{
    Planes p;
    p.y = atlas;
    p.u = atlas + (size_t)w * h;
    p.v = p.u + w / 2;
    p.y_pitch = p.c_pitch = w;
    p.w = w;
    p.h = h;
    return p;
}

bool part_of(uint32_t w, uint32_t h, uint32_t box_w, uint32_t box_h, Camera side, const Cut &cut, Part *out)
{
    if (w < 16 || h < 16 || box_w < 16 || box_h < 16 || w > 8192 || h > 8192 || box_w > 8192 || box_h > 8192)
        return false;
    const unsigned zoom = std::min(400u, std::max(100u, cut.zoom));
    const unsigned across = std::min(100u, cut.across), down = std::min(100u, cut.down);
    uint64_t ph = (uint64_t)h * 100 / zoom;
    uint64_t pw = ph * box_w / box_h;
    if (pw > w) {                       /* a box wider than the picture: its whole width then */
        pw = w;
        ph = std::min<uint64_t>(h, pw * box_h / box_w);
    }
    out->w = std::max(8u, even(pw));
    out->h = std::max(8u, even(ph));
    const uint32_t left = w - out->w, over = h - out->h;
    /* The rear is at the left end of the left camera's picture. */
    const unsigned a = side == Camera::Right ? 100 - across : across;
    out->x = even((uint64_t)left * a / 100);
    out->y = even((uint64_t)over * down / 100);
    return true;
}

/* A triangle over the source, one source sample wide each way when making
 * larger (bilinear), as wide as the step when making smaller (so that thin
 * lines do not flicker); at the same size the sample itself. Edge samples
 * repeat. */
void Cutter::Axis::make(uint32_t from_, uint32_t n_, uint32_t out_, bool flip_)
{
    if (from == from_ && n == n_ && out == out_ && flip == flip_ && taps)
        return;
    from = from_; n = n_; out = out_; flip = flip_;
    const double step = (double)n / out, reach = std::max(1.0, step);
    taps = (uint32_t)(reach * 2) + 2;
    first.assign(out, 0);
    weight.assign((size_t)out * taps, 0);
    std::vector<double> w(taps);
    for (uint32_t i = 0; i < out; i++) {
        const double at = ((double)i + 0.5) * step - 0.5;
        const long lo = (long)(at - reach) - 1;
        double sum = 0;
        /* Samples past an edge count as the edge's. */
        const long f = std::min<long>(std::max<long>(lo + 1, 0), (long)n > (long)taps ? (long)n - (long)taps : 0);
        std::fill(w.begin(), w.end(), 0.0);
        for (long s = lo; s <= lo + (long)taps + 1; s++) {
            const double d = at > (double)s ? at - (double)s : (double)s - at;
            const double k = reach - d;
            if (k <= 0)
                continue;
            const long in = std::min<long>(std::max<long>(s, 0), (long)n - 1);
            const long slot = std::min<long>(std::max<long>(in - f, 0), (long)taps - 1);
            w[(size_t)slot] += k;
            sum += k;
        }
        const uint32_t o = flip ? out - 1 - i : i;
        first[o] = from + (uint32_t)f;
        int total = 0, best = 0;
        for (uint32_t t = 0; t < taps; t++) {
            const int q = (int)(w[t] * 256 / sum + 0.5);
            weight[(size_t)o * taps + t] = (uint16_t)q;
            total += q;
            if (q > (int)weight[(size_t)o * taps + (size_t)best])
                best = (int)t;
        }
        weight[(size_t)o * taps + (size_t)best] = (uint16_t)(weight[(size_t)o * taps + (size_t)best] + 256 - total);
    }
    /* No more of them than any output sample needs. */
    uint32_t most = 1;
    auto lead = [&](uint32_t o) {
        uint32_t t = 0;
        while (!weight[(size_t)o * taps + t])
            t++;
        return t;
    };
    for (uint32_t o = 0; o < out; o++) {
        uint32_t last = taps - 1;
        while (!weight[(size_t)o * taps + last])
            last--;
        most = std::max(most, last + 1 - lead(o));
    }
    const uint32_t room = std::min(taps, n) - most;     /* so that none of them lies past the source's end */
    for (uint32_t o = 0; o < out; o++) {
        const uint32_t skip = std::min(lead(o), room);
        first[o] += skip;
        for (uint32_t t = 0; t < most; t++)
            weight[(size_t)o * most + t] = weight[(size_t)o * taps + skip + t];
    }
    taps = most;
    weight.resize((size_t)out * taps);
}

void Cutter::plane(const uint8_t *src, size_t pitch, const Axis &ax, const Axis &ay, const uint8_t *levels, uint8_t *dst,
                   size_t dst_pitch)
{
    /* Across first: each source row of the part once. One and two samples to
     * an output sample by themselves: the same size, and any larger one. */
    const uint32_t n = ax.out, tx = ax.taps, ty = ay.taps;
    const uint32_t *first = ax.first.data();
    rows_.resize((size_t)ay.n * n);
    for (uint32_t r = 0; r < ay.n; r++) {
        const uint8_t *s = src + (size_t)(ay.from + r) * pitch;
        uint8_t *d = rows_.data() + (size_t)r * n;
        const uint16_t *w = ax.weight.data();
        if (tx == 1) {
            for (uint32_t x = 0; x < n; x++)
                d[x] = levels[s[first[x]]];
        } else if (tx == 2) {
            for (uint32_t x = 0; x < n; x++) {
                const uint8_t *p = s + first[x];
                d[x] = levels[((uint32_t)p[0] * w[2 * x] + (uint32_t)p[1] * w[2 * x + 1] + 128) >> 8];
            }
        } else {
            for (uint32_t x = 0; x < n; x++, w += tx) {
                const uint8_t *p = s + first[x];
                uint32_t sum = 128;
                for (uint32_t t = 0; t < tx; t++)
                    sum += (uint32_t)p[t] * w[t];
                d[x] = levels[sum >> 8];
            }
        }
    }
    /* Then down, whole rows at a time. No sum is above 255 * 256 + 128. */
    sum_.resize(n);
    uint16_t *__restrict sum = sum_.data();
    for (uint32_t y = 0; y < ay.out; y++) {
        const uint8_t *p = rows_.data() + (size_t)(ay.first[y] - ay.from) * n;
        const uint16_t *w = ay.weight.data() + (size_t)y * ty;
        uint8_t *__restrict d = dst + (size_t)y * dst_pitch;
        if (ty == 1) {
            memcpy(d, p, n);
            continue;
        }
        for (uint32_t x = 0; x < n; x++)
            sum[x] = 128;
        for (uint32_t t = 0; t < ty; t++, p += n) {
            const uint16_t k = w[t];
            if (!k)
                continue;
            for (uint32_t x = 0; x < n; x++)
                sum[x] = (uint16_t)(sum[x] + p[x] * k);
        }
        for (uint32_t x = 0; x < n; x++)
            d[x] = (uint8_t)(sum[x] >> 8);
    }
}

/* The distance to a rectangle with round corners, smoothed: nothing is left at
 * its edge, all of it a sixteenth of the box further in. Then what is beside the
 * lit columns. */
void Cutter::Fade::make(uint32_t w_, uint32_t h_, unsigned step, const Look &look_)
{
    if (w == w_ && h == h_ && look == look_)
        return;
    w = w_; h = h_; look = look_;
    auto smooth = [](double t) {
        t = std::min(1.0, std::max(0.0, t));
        return t * t * (3 - 2 * t);
    };
    std::vector<double> light(w, 1.0);
    for (uint32_t x = 0; x < w && look.lit_w; x++) {
        const double at = (x + 0.5) * step, low = Look::kDim / 256.0, end = look.lit + look.lit_w;
        const double beside = std::max(look.lit - at, at - end);
        light[x] = low + (1 - low) * smooth(1 - beside / Look::kDimOver);
    }
    keep.resize((size_t)w * h);
    from.assign(h, w);
    to.assign(h, w);
    const double half_w = w * step / 2.0, half_h = h * step / 2.0, size = 2 * std::min(half_w, half_h);
    const double soft = size / 16, round = size / 5;
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++) {
            const double qx = std::fabs((x + 0.5) * step - half_w) - (half_w - round);
            const double qy = std::fabs((y + 0.5) * step - half_h) - (half_h - round);
            const double in = round - std::hypot(std::max(qx, 0.0), std::max(qy, 0.0)) - std::min(std::max(qx, qy), 0.0);
            const unsigned k = (unsigned)(256 * (look.soft ? smooth(in / soft) : 1) * light[x] + 0.5);
            keep[(size_t)y * w + x] = (uint16_t)k;
            if (k == 256) {
                if (from[y] == w)
                    from[y] = x;
                to[y] = x + 1;
            }
        }
}

void Cutter::Fade::lay(uint8_t *plane, size_t pitch, unsigned ground) const
{
    for (uint32_t y = 0; y < h; y++) {
        uint8_t *__restrict p = plane + (size_t)y * pitch;
        const uint16_t *k = keep.data() + (size_t)y * w;
        const uint16_t g = (uint16_t)ground;
        auto some = [&](uint32_t x, uint32_t end) {     /* never above 255 * 256 + 128 */
            for (; x < end; x++)
                p[x] = (uint8_t)((uint16_t)(p[x] * k[x] + g * (256 - k[x]) + 128) >> 8);
        };
        some(0, from[y]);
        some(to[y], w);
    }
}

void Cutter::cut(const Planes &in, const Part &part, bool mirror, bool limited, uint32_t out_w, uint32_t out_h, const Look &look,
                 std::vector<uint8_t> *out)
{
    out->resize(atlas_bytes(out_w, out_h));
    yx_.make(part.x, part.w, out_w, mirror);
    yy_.make(part.y, part.h, out_h, false);
    cx_.make(part.x / 2, part.w / 2, out_w / 2, mirror);
    cy_.make(part.y / 2, part.h / 2, out_h / 2, false);
    uint8_t *y = out->data(), *u = y + (size_t)out_w * out_h, *v = u + out_w / 2;
    const uint8_t *ly = limited ? kLevels.y : kLevels.same, *lc = limited ? kLevels.c : kLevels.same;
    plane(in.y, in.y_pitch, yx_, yy_, ly, y, out_w);
    plane(in.u, in.c_pitch, cx_, cy_, lc, u, out_w);
    plane(in.v, in.c_pitch, cx_, cy_, lc, v, out_w);
    if (!look.soft && !look.lit_w)
        return;
    fy_.make(out_w, out_h, 1, look);
    fc_.make(out_w / 2, out_h / 2, 2, look);
    fy_.lay(y, out_w, 0);
    fc_.lay(u, out_w, 128);
    fc_.lay(v, out_w, 128);
}

}  // namespace sidecam
