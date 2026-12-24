// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The part of a side camera's picture that goes on the cluster: cut out,
 * scaled to the box, turned over like a mirror and made to lie on the cluster
 * as its map does, on the CPU. (The unit's VPP could cut too, but that path
 * has not been seen working on a car.)
 *
 * The side cameras look sideways out of the mirrors: the car's rear is at the
 * left end of the left camera's picture and at the right end of the right
 * one's. The app counts across from the rear, so one setting does both. */
#ifndef SIDECAM_CUT_H
#define SIDECAM_CUT_H

#include <stddef.h>
#include <stdint.h>
#include <vector>

#include "cam_tag.h"

namespace sidecam {

/* A 4:2:0 picture's three planes; w and h even. */
struct Planes {
    const uint8_t *y = nullptr, *u = nullptr, *v = nullptr;
    size_t y_pitch = 0, c_pitch = 0;
    uint32_t w = 0, h = 0;
};

/* The planes of an atlas as cluster-render and its decoder lay them out: Y
 * (w x h), under it U and V side by side (w/2 each, h/2 rows). */
Planes atlas_planes(const uint8_t *atlas, uint32_t w, uint32_t h);
inline size_t atlas_bytes(uint32_t w, uint32_t h) { return (size_t)w * h * 3 / 2; }

struct Cut {
    unsigned zoom = 100;     /* percent: 100 the picture's whole height, up to 400 */
    unsigned across = 0;     /* percent of what is left over: 0 the rear end, 100 the front end */
    unsigned down = 50;      /* 0 the top, 100 the bottom */
    bool mirror = true;
    bool operator==(const Cut &o) const { return zoom == o.zoom && across == o.across && down == o.down && mirror == o.mirror; }
};

struct Part {
    uint32_t x = 0, y = 0, w = 0, h = 0;   /* all even */
};

/* The part of a w x h picture of this side's camera that fills a box of
 * box_w x box_h without stretching it. False when a size is nonsense. */
bool part_of(uint32_t w, uint32_t h, uint32_t box_w, uint32_t box_h, Camera side, const Cut &cut, Part *out);

/* How a picture lies on the cluster. */
struct Look {
    /* It fades to black toward its edges and its round corners, so that on the
     * dark map no edge of it is seen. */
    bool soft = true;
    /* The columns that stay as bright as they came: from lit on, lit_w of
     * them. BMW's numbers stand on what lies beside them: within kDimOver
     * columns it goes down to kDim / 256. lit_w 0: all of it stays. */
    uint32_t lit = 0, lit_w = 0;
    static const unsigned kDim = 144, kDimOver = 230;
    bool operator==(const Look &o) const { return soft == o.soft && lit == o.lit && lit_w == o.lit_w; }
};

/* Cuts and scales; kept between frames so that its tables and buffers are
 * made once. */
class Cutter {
public:
    /* limited: the picture's levels are 16-235 (16-240 for colour), as video
     * has them unless it says otherwise; the cluster takes 0-255. out: an
     * atlas of out_w x out_h (out_w a multiple of 4, out_h even). */
    void cut(const Planes &in, const Part &part, bool mirror, bool limited, uint32_t out_w, uint32_t out_h, const Look &look,
             std::vector<uint8_t> *out);

private:
    /* One output sample: from source samples first.. with these weights
     * (their sum 256), as few of them as do. */
    struct Axis {
        uint32_t from = 0, n = 0, out = 0;
        bool flip = false;
        uint32_t taps = 0;
        std::vector<uint32_t> first;
        std::vector<uint16_t> weight;
        void make(uint32_t from_, uint32_t n_, uint32_t out_, bool flip_);
    };
    void plane(const uint8_t *src, size_t pitch, const Axis &ax, const Axis &ay, const uint8_t *levels, uint8_t *dst, size_t dst_pitch);

    /* How much of the picture is left at each sample of a plane (0-256), and
     * where in each row it is all of it. */
    struct Fade {
        uint32_t w = 0, h = 0;
        Look look;
        std::vector<uint16_t> keep;
        std::vector<uint32_t> from, to;
        void make(uint32_t w_, uint32_t h_, unsigned step, const Look &look_);     /* step: picture samples per sample of the plane */
        void lay(uint8_t *plane, size_t pitch, unsigned ground) const;
    };

    Axis yx_, yy_, cx_, cy_;
    Fade fy_, fc_;
    std::vector<uint8_t> rows_;            /* source rows already scaled across */
    std::vector<uint16_t> sum_;            /* one output row, while its source rows are added up */
};

}  // namespace sidecam

#endif
