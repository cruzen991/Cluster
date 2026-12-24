// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The parts by themselves: the tag, the matching, the cut, the asks, and the
 * way of a picture with a decoder that is only made up. */
#include <string.h>
#include <algorithm>
#include <random>

#include "ask.h"
#include "cam_tag.h"
#include "check.h"
#include "cut.h"
#include "picker.h"
#include "sidecam.h"

using namespace sidecam;

namespace {

using Bytes = std::vector<uint8_t>;

Bytes tag_nal(uint8_t app, uint8_t view)
{
    uint8_t b[32];
    const size_t n = write_tag(b, app, view);
    return Bytes(b, b + n);
}
Bytes annexb(std::initializer_list<Bytes> nals)
{
    Bytes out;
    for (const Bytes &n : nals) {
        const uint8_t sc[4] = {0, 0, 0, 1};
        out.insert(out.end(), sc, sc + 4);
        out.insert(out.end(), n.begin(), n.end());
    }
    return out;
}

void tags()
{
    const Camera want[12] = {Camera::None, Camera::Front, Camera::Rear, Camera::Left, Camera::Right, Camera::Front, Camera::Rear,
                             Camera::Left, Camera::Right, Camera::Two, Camera::Two, Camera::None};
    for (uint8_t v = 0; v < 12; v++)
        for (uint8_t app : {50, 51}) {
            Tag t;
            const Bytes n = tag_nal(app, v);
            EQUAL(parse_tags(n.data(), n.size(), &t), 1);
            EQUAL((int)t.camera, (int)want[v]);
            EQUAL((int)t.raw[1], (int)app);
            EQUAL((int)t.raw[3], (int)v);
        }
    Tag t;
    for (uint8_t app : {0, 3, 52, 255}) {      /* a parking view, a crash recording: no camera of ours */
        const Bytes n = tag_nal(app, 3);
        EQUAL(parse_tags(n.data(), n.size(), &t), 1);
        CHECK(t.camera == Camera::None);
    }
}

void tags_not_ours()
{
    Tag t;
    Bytes n = tag_nal(51, 3);
    for (size_t i = 3; i < 19; i++) {          /* every byte of the UUID counts */
        Bytes m = n;
        m[i] ^= 1;
        EQUAL(parse_tags(m.data(), m.size(), &t), 0);
    }
    for (size_t len = 0; len + 1 < n.size(); len++)    /* cut short anywhere */
        EQUAL(parse_tags(n.data(), len, &t), 0);
    n[0] = 5;                                  /* not an SEI */
    EQUAL(parse_tags(n.data(), n.size(), &t), 0);
    /* behind another message in the same NAL unit, and that one 300 bytes long */
    Bytes m = {6, 5, 0xff, 45};
    for (int i = 0; i < 300; i++)
        m.push_back((uint8_t)(i % 7 + 1));
    const Bytes own = tag_nal(51, 4);
    m.insert(m.end(), own.begin() + 1, own.end());
    EQUAL(parse_tags(m.data(), m.size(), &t), 1);
    CHECK(t.camera == Camera::Right);
    /* noise never crashes the reader nor makes a tag */
    std::mt19937 r(1);
    for (int i = 0; i < 20000; i++) {
        Bytes x(r() % 60);
        for (uint8_t &b : x)
            b = (uint8_t)(r() % 4 ? r() : 0);
        if (!x.empty())
            x[0] = 6;
        EQUAL(parse_tags(x.data(), x.size(), &t), 0);
    }
}

void tag_of_unit()
{
    const Bytes slice = {0x41, 0x9a, 1, 2, 3}, sps = {0x67, 1, 2}, L = tag_nal(51, 3), R = tag_nal(51, 8);
    Tag t;
    Bytes au = annexb({sps, L, slice});
    CHECK(tag_of_au(au.data(), au.size(), &t) && t.camera == Camera::Left);
    au = annexb({sps, slice});
    CHECK(!tag_of_au(au.data(), au.size(), &t) && t.camera == Camera::None);
    au = annexb({L, R, slice});                /* two that disagree */
    CHECK(!tag_of_au(au.data(), au.size(), &t) && t.camera == Camera::None);
    au = annexb({L, tag_nal(50, 7), slice});   /* two that agree */
    CHECK(tag_of_au(au.data(), au.size(), &t) && t.camera == Camera::Left);
    au = annexb({slice, R});                   /* after the picture: the next one's */
    CHECK(!tag_of_au(au.data(), au.size(), &t));
    CHECK(!tag_of_au(nullptr, 0, &t));
}

AuInfo info(Camera c, bool key = false, bool lost = false, bool sps = false)
{
    AuInfo i;
    i.camera = c;
    i.key = key;
    i.lost = lost;
    i.sps = sps;
    return i;
}

void picker_exact()
{
    Picker p;
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);      /* nothing fed */
    p.fed(info(Camera::Left, true));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    p.fed(info(Camera::Right));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Right);
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    CHECK(p.frame(-1, Picker::Whole).camera == Camera::None);     /* not matched by the decoder */
    p.fed(info(Camera::None));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
}

void picker_late()
{
    /* Two cameras in turn and a decoder that is late: never certain. */
    Picker p;
    p.fed(info(Camera::Left, true));
    for (int i = 0; i < 40; i++) {
        p.fed(info(i % 2 ? Camera::Left : Camera::Right));
        for (int held = 1; held < 6; held++)
            CHECK(p.frame(held, Picker::Whole).camera == Camera::None);
    }
    /* One camera: certain, also late; at the change, not until every unit it could be from is the new one's. */
    Picker q;
    q.fed(info(Camera::Left, true));
    for (int i = 0; i < 10; i++)
        q.fed(info(Camera::Left));
    CHECK(q.frame(2, Picker::Whole).camera == Camera::Left);
    CHECK(q.frame(Picker::kMaxHeld + 1, Picker::Whole).camera == Camera::None);
    for (int i = 0; i < 4; i++) {
        q.fed(info(Camera::Right));
        CHECK(q.frame(2, Picker::Whole).camera == Camera::None);
    }
    q.fed(info(Camera::Right));
    CHECK(q.frame(2, Picker::Whole).camera == Camera::Right);
    /* A new sequence: the decoder may be emptying the old one. */
    q.fed(info(Camera::Left, true, false, true));
    CHECK(q.frame(0, Picker::Whole).camera == Camera::None);
    q.fed(info(Camera::Left));
    CHECK(q.frame(0, Picker::Whole).camera == Camera::Left);
}

void picker_damaged()
{
    Picker p;
    p.fed(info(Camera::Left));                             /* joined without an IDR: what came before is not known */
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    p.fed(info(Camera::Left, true));
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    p.fed(info(Camera::Left, false, true));                /* packets lost: old pieces, however long after it */
    for (int i = 0; i < 500; i++) {
        CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
        p.fed(info(Camera::Left));
    }
    p.fed(info(Camera::Left, true, true));                 /* an IDR that lost packets itself does not do */
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    p.fed(info(Camera::Left, true));                       /* a whole one does */
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    CHECK(p.frame(0, Picker::Damaged).camera == Camera::None);        /* unless the decoder says it is damaged: then what follows is too */
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    p.fed(info(Camera::Left, true));
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    p.failed();                                            /* or could not decode a unit */
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    /* In turn: a unit whose tag got lost is the other camera's, though both around it are this one's. */
    Picker q;
    q.fed(info(Camera::Left, true));
    q.fed(info(Camera::None, false, true));
    q.fed(info(Camera::Left, false, true));
    CHECK(q.frame(0, Picker::Whole).camera == Camera::None);
    /* A damaged picture that comes out late, when a whole start has gone in already: that start stays whole. */
    Picker r;
    r.fed(info(Camera::Left, true));
    for (int i = 0; i < 5; i++)
        r.fed(info(Camera::Left));
    r.fed(info(Camera::Left, true));
    for (int i = 0; i < 4; i++)
        r.fed(info(Camera::Left));
    CHECK(r.frame(5, Picker::Damaged).camera == Camera::None);
    CHECK(r.frame(0, Picker::Whole).camera == Camera::Left);
    CHECK(r.frame(4, Picker::Whole).camera == Camera::None);       /* it may still be the damaged one before the start */
}

/* One that refers to no other, with its own parameter sets: the same ones as before, or others. */
AuInfo alone(Camera c, bool lost = false, bool other = false)
{
    AuInfo i = info(c, false, lost, other);
    i.alone = true;
    return i;
}

void picker_alone()
{
    Picker p;
    p.fed(alone(Camera::Left));                            /* joined anywhere, and no IDR ever: each one counts by itself */
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    for (int i = 0; i < 200; i++) {
        const Camera c = i % 2 ? Camera::Left : Camera::Right;
        p.fed(alone(c));
        CHECK(p.frame(0, Picker::Whole).camera == c);
        CHECK(p.frame(1, Picker::Whole).camera == Camera::None);   /* late: one of two */
    }
    p.fed(alone(Camera::Left, true));                      /* packets lost: that one, and no other */
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    p.fed(alone(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    /* what refers to others needs a whole IDR before it, and no such picture stands in for one */
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    EQUAL(std::string(p.frame(0, Picker::Whole).why), std::string("something missing since the last whole start"));
    p.fed(alone(Camera::Left));
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    p.fed(info(Camera::Left, true));
    p.fed(alone(Camera::Left));
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::Left);
    p.fed(alone(Camera::Left, true));                      /* and a loss in between breaks it */
    p.fed(alone(Camera::Left));
    p.fed(info(Camera::Left));
    CHECK(p.frame(0, Picker::Whole).camera == Camera::None);
    /* The decoder missed what others refer to: no matter to one that refers to none. Damage of its own is. */
    Picker q;
    for (int i = 0; i < 4; i++)
        q.fed(alone(Camera::Left));
    CHECK(q.frame(0, Picker::Refs).camera == Camera::Left);
    CHECK(q.frame(0, Picker::Damaged).camera == Camera::None);
    EQUAL(std::string(q.frame(0, Picker::Damaged).why), std::string("the decoder says it is damaged"));
    q.fed(alone(Camera::Left));
    CHECK(q.frame(0, Picker::Whole).camera == Camera::Left);
    q.failed();
    CHECK(q.frame(0, Picker::Whole).camera == Camera::None);
    q.fed(alone(Camera::Left));
    CHECK(q.frame(0, Picker::Whole).camera == Camera::Left);
    q.fed(info(Camera::Left, true));
    q.fed(info(Camera::Left));
    CHECK(q.frame(0, Picker::Whole).camera == Camera::Left);
    CHECK(q.frame(0, Picker::Refs).camera == Camera::None);
    CHECK(q.frame(0, Picker::Whole).camera == Camera::None);
    q.fed(alone(Camera::Left));
    CHECK(q.frame(1, Picker::Refs).camera == Camera::None);        /* late: perhaps the one before, which does refer */
    /* Other parameter sets: the decoder may start over, and empty itself of the one before. */
    Picker s;
    s.fed(alone(Camera::Right));
    s.fed(alone(Camera::Left, false, true));
    CHECK(s.frame(0, Picker::Whole).camera == Camera::None);
    s.fed(alone(Camera::Left));
    CHECK(s.frame(0, Picker::Whole).camera == Camera::Left);
}

void parts()
{
    Part p;
    Cut c;
    /* The left camera: its rear end is its left one; the right camera's, its right one. */
    CHECK(part_of(1280, 480, 336, 368, Camera::Left, c, &p));
    EQUAL(p.x, 0u); EQUAL(p.y, 0u); EQUAL(p.h, 480u); EQUAL(p.w, 438u);
    CHECK(part_of(1280, 480, 336, 368, Camera::Right, c, &p));
    EQUAL(p.x + p.w, 1280u);
    c.across = 100;
    CHECK(part_of(1280, 480, 336, 368, Camera::Left, c, &p));
    EQUAL(p.x + p.w, 1280u);
    CHECK(part_of(1280, 480, 336, 368, Camera::Right, c, &p));
    EQUAL(p.x, 0u);
    std::mt19937 r(2);
    for (int i = 0; i < 20000; i++) {
        const uint32_t w = (16 + r() % 2000) & ~1u, h = (16 + r() % 1200) & ~1u, bw = (16 + r() % 1088) & ~3u, bh = (16 + r() % 480) & ~1u;
        c.zoom = r() % 500; c.across = r() % 120; c.down = r() % 120;
        CHECK(part_of(w, h, bw, bh, r() % 2 ? Camera::Left : Camera::Right, c, &p));
        CHECK(p.x % 2 == 0 && p.y % 2 == 0 && p.w % 2 == 0 && p.h % 2 == 0 && p.w >= 8 && p.h >= 8);
        CHECK(p.x + p.w <= w && p.y + p.h <= h);
    }
    CHECK(!part_of(0, 480, 336, 368, Camera::Left, c, &p));
    CHECK(!part_of(1280, 480, 4, 368, Camera::Left, c, &p));
}

/* A picture whose columns say where they are. */
Bytes ramp(uint32_t w, uint32_t h)
{
    Bytes a(atlas_bytes(w, h));
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++)
            a[(size_t)y * w + x] = (uint8_t)(x * 255 / (w - 1));
    for (uint32_t y = 0; y < h / 2; y++)
        for (uint32_t x = 0; x < w / 2; x++) {
            a[(size_t)(h + y) * w + x] = (uint8_t)(x * 255 / (w / 2 - 1));
            a[(size_t)(h + y) * w + w / 2 + x] = (uint8_t)(y * 255 / (h / 2 - 1));
        }
    return a;
}

/* As it was cut, nothing laid over it. */
Look bare()
{
    Look l;
    l.soft = false;
    return l;
}

void cuts()
{
    const uint32_t W = 1280, H = 480, w = 336, h = 368;
    const Bytes a = ramp(W, H);
    const Planes in = atlas_planes(a.data(), W, H);
    Cutter k;
    Bytes out;
    Part p;
    CHECK(part_of(W, H, w, h, Camera::Left, Cut(), &p));
    k.cut(in, p, false, false, w, h, bare(), &out);
    EQUAL(out.size(), atlas_bytes(w, h));
    auto at = [&](uint32_t x, uint32_t y) { return (int)out[(size_t)y * w + x]; };
    /* across: from the rear end (0) to 438/1280 of the picture's width */
    CHECK(at(0, 100) <= 1 && abs(at(w - 1, 100) - 438 * 255 / 1280) <= 1);
    for (uint32_t x = 1; x < w; x++)
        CHECK(at(x, 50) >= at(x - 1, 50));
    /* turned over: the same, the other way round; colour with it */
    const Bytes plain = out;
    k.cut(in, p, true, false, w, h, bare(), &out);
    for (uint32_t y = 0; y < h; y += 7)
        for (uint32_t x = 0; x < w; x++)
            EQUAL(at(x, y), (int)plain[(size_t)y * w + (w - 1 - x)]);
    const size_t U = (size_t)w * h, V = U + w / 2;
    for (uint32_t x = 0; x < w / 2; x++) {
        EQUAL((int)out[U + 9 * w + x], (int)plain[U + 9 * w + (w / 2 - 1 - x)]);
        EQUAL((int)out[V + 9 * w + x], (int)plain[V + 9 * w + (w / 2 - 1 - x)]);
    }
    CHECK(out[V + (size_t)(h / 2 - 1) * w] >= 254 && out[V] <= 1);    /* down: the whole height */
    /* flat stays flat at any size: the weights add up, also for the brightest */
    for (uint8_t level : {77, 255}) {
        const Bytes flat(atlas_bytes(W, H), level);
        for (unsigned zoom : {100, 130, 250, 400})
            for (uint32_t bw : {w, 1088u}) {
                Cut c;
                c.zoom = zoom;
                c.across = 37;
                CHECK(part_of(W, H, bw, h, Camera::Right, c, &p));
                k.cut(atlas_planes(flat.data(), W, H), p, true, false, bw, h, bare(), &out);
                for (uint8_t v : out)
                    EQUAL((int)v, (int)level);
            }
    }
    /* at the same size each sample is itself, from its own place */
    std::mt19937 r(4);
    Bytes any(atlas_bytes(W, H));
    for (uint8_t &v : any)
        v = (uint8_t)r();
    Cut c;
    c.across = 50;
    CHECK(part_of(W, H, 1088, H, Camera::Left, c, &p));
    EQUAL(p.w, 1088u); EQUAL(p.h, H); EQUAL(p.x, 96u);
    k.cut(atlas_planes(any.data(), W, H), p, true, false, 1088, H, bare(), &out);
    for (uint32_t y = 0; y < H; y++)
        for (uint32_t x = 0; x < 1088; x++)
            EQUAL((int)out[(size_t)y * 1088 + x], (int)any[(size_t)y * W + p.x + (1087 - x)]);
    for (uint32_t y = 0; y < H / 2; y++)
        for (uint32_t x = 0; x < 544; x++) {
            EQUAL((int)out[(size_t)(H + y) * 1088 + x], (int)any[(size_t)(H + y) * W + p.x / 2 + (543 - x)]);
            EQUAL((int)out[(size_t)(H + y) * 1088 + 544 + x], (int)any[(size_t)(H + y) * W + W / 2 + p.x / 2 + (543 - x)]);
        }
    /* limited levels: black and white become the cluster's, grey stays grey */
    Bytes lv(atlas_bytes(64, 64), 128);
    for (size_t i = 0; i < 64 * 64; i++)
        lv[i] = i % 64 < 32 ? 16 : 235;
    Part all;
    all.w = all.h = 64;
    k.cut(atlas_planes(lv.data(), 64, 64), all, false, true, 64, 64, bare(), &out);
    EQUAL((int)out[10], 0); EQUAL((int)out[50], 255); EQUAL((int)out[64 * 64 + 5], 128);
}

void soft_edges()
{
    const uint32_t W = 1280, H = 480, w = 504, h = 368;
    const Bytes flat(atlas_bytes(W, H), 200);
    Cutter k;
    Bytes out;
    Part p;
    CHECK(part_of(W, H, w, h, Camera::Left, Cut(), &p));
    k.cut(atlas_planes(flat.data(), W, H), p, true, false, w, h, Look(), &out);
    auto at = [&](uint32_t x, uint32_t y) { return (int)out[(size_t)y * w + x]; };
    auto u = [&](uint32_t x, uint32_t y) { return (int)out[(size_t)(h + y) * w + x]; };
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++) {
            EQUAL(at(x, y), at(w - 1 - x, y));
            EQUAL(at(x, y), at(x, h - 1 - y));
            if (x == 0 || y == 0)
                CHECK(at(x, y) <= 1);                                  /* black at the edge: none to be seen on the dark map */
            const uint32_t ex = std::min(x, w - 1 - x), ey = std::min(y, h - 1 - y);
            if (ex >= 24 && ey >= 24 && (ex >= 74 || ey >= 74))
                EQUAL(at(x, y), 200);                                  /* the middle as it was */
            if (x && y)
                CHECK(abs(at(x, y) - at(x - 1, y)) <= 14 && abs(at(x, y) - at(x, y - 1)) <= 14);   /* no line anywhere */
        }
    CHECK(at(20, 20) == 0 && at(20, 184) > 90 && at(252, 20) > 90);        /* the corners are round */
    for (uint32_t y = 0; y < h / 2; y++)
        for (uint32_t x = 0; x < w / 2; x++) {
            EQUAL(u(x, y), u(w / 2 - 1 - x, y));
            EQUAL(u(x, y), u(w / 2 + x, y));                               /* U and V alike */
        }
    CHECK(abs(u(0, 92) - 128) <= 1 && u(126, 92) == 200);                  /* the colour goes with it */
}

/* The whole map, with the numbers' sides dimmed: what the app asks for. */
Look numbers()
{
    Look l;
    l.lit = 270;
    l.lit_w = 548;
    return l;
}

void sides_under_the_numbers()
{
    const uint32_t W = 1280, H = 480, w = 1088, h = 480;
    const Bytes flat(atlas_bytes(W, H), 200);
    Cutter k;
    Bytes out, soft, hard;
    Part p;
    CHECK(part_of(W, H, w, h, Camera::Left, Cut(), &p));
    auto cut = [&](const Look &l, Bytes *to) { k.cut(atlas_planes(flat.data(), W, H), p, true, false, w, h, l, to); };
    cut(Look(), &soft);
    cut(numbers(), &out);                      /* the same cutter, another look: not the one before */
    Look only = numbers();
    only.soft = false;
    cut(only, &hard);
    auto at = [&](const Bytes &a, uint32_t x, uint32_t y) { return (int)a[(size_t)y * w + x]; };
    auto u = [&](const Bytes &a, uint32_t x, uint32_t y) { return (int)a[(size_t)(h + y) * w + x]; };
    const int dim = (200 * (int)Look::kDim + 128) >> 8;
    EQUAL(dim, 113);                                       /* more than half of it is left */
    for (uint32_t x = 0; x < w; x++) {
        const int v = at(hard, x, 240);
        if (x >= 270 && x < 818)
            EQUAL(v, 200);                                 /* as it came, between the numbers */
        if (x < 40 || x >= 1048)
            CHECK(abs(v - dim) <= 1);                      /* the numbers stand on these */
        if (x)
            CHECK(abs(v - at(hard, x - 1, 240)) <= 3);     /* smoothly there: no line */
        if (x && x < 270)
            CHECK(v >= at(hard, x - 1, 240));
        if (x > 818)
            CHECK(v <= at(hard, x - 1, 240));
        if (x < 270)
            EQUAL(v, at(hard, 1087 - x, 240));             /* both sides alike */
        EQUAL(at(hard, x, 0), v);                          /* the same from top to bottom */
        EQUAL(at(hard, x, h - 1), v);
    }
    /* the edges and corners fade as ever, and what is dimmed stays under them */
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++) {
            const int both = (at(soft, x, y) * at(hard, x, y) + 100) / 200;
            CHECK(abs(at(out, x, y) - both) <= 2);
            if (x == 0 || y == 0 || x == w - 1 || y == h - 1)
                CHECK(at(out, x, y) <= 1);
        }
    for (uint32_t y = 0; y < h / 2; y++)
        for (uint32_t x = 0; x < w / 2; x++)
            EQUAL(u(out, x, y), u(out, w / 2 + x, y));     /* U and V alike */
    /* the colour goes with it: toward grey, not toward green */
    const int grey = 128 + (200 - 128) * (int)Look::kDim / 256;
    CHECK(u(hard, 250, 120) == 200 && abs(u(hard, 10, 120) - grey) <= 1 && abs(u(hard, 533, 120) - grey) <= 1);
    /* a new look of the same size is seen at once, and the one before comes back as it was */
    Bytes again;
    cut(Look(), &again);
    CHECK(again == soft);
    cut(numbers(), &again);
    CHECK(again == out);
}

void asks()
{
    std::string err;
    Ask a = parse_ask("{\"op\":\"show\",\"lease\":1500,\"camera\":\"left\",\"box\":{\"x\":286,\"y\":72,\"w\":336,\"h\":368},\"mirror\":false,"
                      "\"zoom\":130,\"across\":10,\"down\":40}", &err);
    EQUAL(err, std::string());
    CHECK(a.op == Ask::Show && a.show.camera == Camera::Left && !a.show.cut.mirror);
    EQUAL(a.show.cut.zoom, 130u); EQUAL(a.show.cut.across, 10u); EQUAL(a.show.cut.down, 40u);
    EQUAL(a.show.box.x, 286); EQUAL(a.show.box.w, 336u); EQUAL(a.show.lease_ms, (int64_t)1500);
    CHECK(a.show.look == Look());                                          /* not said: all of it bright */
    /* the whole map, and where BMW's numbers are on it */
    const std::string whole = "{\"op\":\"show\",\"camera\":\"right\",\"box\":{\"x\":0,\"y\":0,\"w\":1088,\"h\":480}";
    a = parse_ask(whole + ",\"lit\":{\"x\":270,\"w\":548}}", &err);
    EQUAL(err, std::string());
    CHECK(a.op == Ask::Show && a.show.camera == Camera::Right && a.show.box == (Box{0, 0, 1088, 480}));
    CHECK(a.show.look == numbers() && a.show.look.soft);
    /* said on the map, kept from the box's corner */
    const std::string in = "{\"op\":\"show\",\"camera\":\"left\",\"box\":{\"x\":100,\"y\":40,\"w\":800,\"h\":400}";
    a = parse_ask(in + ",\"lit\":{\"x\":300,\"w\":600}}", &err);
    EQUAL(err, std::string());
    CHECK(a.show.look.lit == 200 && a.show.look.lit_w == 600);
    for (const char *part : {"\"lit\":{\"x\":99,\"w\":100}", "\"lit\":{\"x\":500,\"w\":401}", "\"lit\":{\"x\":500,\"w\":0}", "\"lit\":{\"x\":500,\"w\":-3}",
                             "\"lit\":{\"x\":500}", "\"lit\":{\"w\":100}", "\"lit\":true"}) {
        CHECK(parse_ask(in + "," + part + "}", &err).op == Ask::None);
        CHECK(err.find("is not in the box") != std::string::npos);
    }
    CHECK(parse_ask(" { \"op\" : \"hide\" } ", &err).op == Ask::Hide);
    CHECK(parse_ask("{\"op\":\"hello\",\"v\":1,\"app\":\"x\",\"more\":[1,{\"a\":[]},\"\\u00e9\"]}", &err).op == Ask::Hello);
    EQUAL(parse_ask("{\"op\":\"sample\",\"secs\":999}", &err).secs, 6);
    const char *bad[] = {"", "{", "[]", "null", "{\"op\":\"show\"}", "{\"op\":\"show\",\"camera\":\"rear\",\"box\":{\"x\":0,\"y\":0,\"w\":100,\"h\":100}}",
        "{\"op\":\"show\",\"camera\":\"left\"}", "{\"op\":\"show\",\"camera\":\"left\",\"box\":{\"x\":900,\"y\":0,\"w\":336,\"h\":368}}",
        "{\"op\":\"show\",\"camera\":\"left\",\"box\":{\"x\":-4,\"y\":0,\"w\":336,\"h\":368}}", "{\"op\":\"show\",\"camera\":\"left\",\"box\":{\"x\":0,\"y\":0,\"w\":1e99,\"h\":368}}",
        "{\"op\":\"reboot\"}", "{\"op\":7}", "{\"op\":\"hide\"} x", "{\"op\":\"hide\",}", "{\"a\":{\"a\":{\"a\":{\"a\":{\"a\":{}}}}}}"};
    for (const char *b : bad) {
        CHECK(parse_ask(b, &err).op == Ask::None);
        CHECK(!err.empty());
    }
    CHECK(parse_ask(std::string(5000, ' '), &err).op == Ask::None);
    Sidecam::Stats s;
    s.w = 1280; s.h = 480;
    Report r;
    r.version = "0.1.0";
    r.shown = true;
    r.fps = 29.97;
    r.decoder = "msdk";
    r.map = "shown";
    const std::string well = state_line(s, r);
    CHECK(well.find("\"size\":\"1280x480\"") != std::string::npos && well.find("\"shown\":true") != std::string::npos);
    CHECK(well.find("fault") == std::string::npos && well.find("error") == std::string::npos && well.find("sample") == std::string::npos);
    r.fault = "stream";
    r.why = "a \"quoted\"\nerror";
    const std::string line = state_line(s, r);
    CHECK(line.find("\"fault\":\"stream\",\"error\":\"a \\\"quoted\\\" error\"") != std::string::npos);
    CHECK(line.find('\n') == std::string::npos);
    /* whole, with every number as long as it gets */
    s.packets = s.units = s.gaps = s.thrown = s.decoded = s.shown = s.doubtful = ~(uint64_t)0;
    s.start_every_ms = s.first_ms = INT64_MIN;
    s.why = "something missing since the last whole start";
    r = Report();
    r.version = "0.1.0";
    r.fps = 1e9;
    r.decoder = "ffmpeg";
    r.map = "blocked";
    const std::string full = state_line(s, r);
    CHECK(full.substr(full.size() - 18) == ",\"map\":\"blocked\"}}" && full.find("\"doubt\":\"something missing since the last whole start\",") != std::string::npos);
}

/* ---- the way of a picture, with a decoder that gives each unit's picture at once ---- */

struct FakeDecoder : VideoDecoder {
    Bytes atlas = Bytes(atlas_bytes(1280, 480), 90);
    int fed = 0, resets = 0, pictures = 0, fail = 0, late = 0;
    Picker::Damage damage = Picker::Whole;
    const char *name() const override { return "fake"; }
    bool feed(const uint8_t *, size_t, bool picture, const Sink &sink, std::string *err) override
    {
        fed++;
        if (fail > 0) {
            fail--;
            *err = "no";
            return false;
        }
        if (picture && fed > late) {
            pictures++;
            Picture p;
            p.planes = atlas_planes(atlas.data(), 1280, 480);
            p.held = late;
            p.damage = damage;
            p.flags = damage == Picker::Whole ? 0 : damage == Picker::Refs ? 0x30 : 2;
            sink(p);
        }
        return true;
    }
    void reset() override { resets++; fed = 0; }
};
struct FakeScreen : Screen {
    int shows = 0, hides = 0;
    bool on = false, soft = false;
    Box box;
    Bytes last;
    void show(const Box &b, std::vector<uint8_t> *a) override
    {
        CHECK(a->size() == atlas_bytes(b.w, b.h));
        shows++;
        on = true;
        box = b;
        last = *a;
    }
    void hide(bool soft_) override { hides++; on = false; soft = soft_; }
};

struct Rig {
    FakeDecoder dec;
    FakeScreen screen;
    Sidecam s{dec, screen};
    int64_t now = 1000;
    uint16_t seq = 1;
    uint32_t ts = 0;
    int64_t waited = 0;          /* each packet, before it is taken in */
    bool busy = false;           /* the screen, with the last picture */
    Bytes last;                  /* packet, for sending it again */
    void packet(const Bytes &nal, bool marker)
    {
        Bytes p = {0x80, (uint8_t)(marker ? 0xe0 : 0x60), (uint8_t)(seq >> 8), (uint8_t)seq, (uint8_t)(ts >> 24), (uint8_t)(ts >> 16), (uint8_t)(ts >> 8),
                   (uint8_t)ts, 0, 0, 0, 1};
        p.insert(p.end(), nal.begin(), nal.end());
        seq++;
        s.datagram(p.data(), p.size(), now - waited, now, busy);
        last = p;
    }
    /* One picture's packets: with a tag for view (0: none), a start or not, the parameter sets with it or not. */
    void unit(uint8_t view, bool start = false, bool sets = true)
    {
        ts += 3000;
        now += 33;
        if (start && sets) {
            packet({0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x3d, 0xa1}, false);
            packet({0x68, 0xce, 0x3c, 0x80}, false);
        }
        if (view)
            packet(tag_nal(51, view), false);
        packet(start ? Bytes{0x65, 0x88, 0x80, 1} : Bytes{0x41, 0x9a, 0x20, 1}, true);
        s.tick(now);
    }
    /* One as a G05's camera unit sends all of them: the parameter sets, the tag, and an I picture that is no IDR one. */
    void own(uint8_t view, bool tag = true)
    {
        ts += 3000;
        now += 33;
        packet({0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x3d, 0xa1}, false);
        packet({0x68, 0xce, 0x3c, 0x80}, false);
        if (tag)
            packet(tag_nal(51, view), false);
        packet({0x41, 0x88, 0x84, 1}, true);
        s.tick(now);
    }
    static Show side(Camera c, int x = 286)
    {
        Show w;
        w.camera = c;
        w.box.x = x; w.box.y = 72; w.box.w = 336; w.box.h = 368;
        return w;
    }
};

void lies_as_asked()
{
    Rig r;
    Show w;
    w.camera = Camera::Left;
    w.box = Box{0, 0, 1088, 480};
    w.look = numbers();
    r.s.show(w, r.now);
    r.unit(3, true);
    EQUAL(r.screen.shows, 1);
    auto at = [&](uint32_t x, uint32_t y) { return (int)r.screen.last[(size_t)y * 1088 + x]; };
    const int grey = (90 - 16) * 255 / 219;                        /* the camera's own, in the cluster's levels */
    EQUAL(at(500, 240), grey);
    CHECK(abs(at(35, 240) - grey * (int)Look::kDim / 256) <= 1 && abs(at(1052, 240) - grey * (int)Look::kDim / 256) <= 1);
    w.camera = Camera::Right;
    r.s.show(w, r.now);
    r.unit(4, true);
    r.unit(4);                                                     /* the start's own could still be the left one's last */
    EQUAL(r.screen.shows, 2);
    /* nothing said of what stays bright: nothing dimmed */
    w.look = Look();
    r.s.show(w, r.now);
    CHECK(r.screen.on);                                            /* the same place: no need to take it away */
    r.unit(4);
    CHECK(at(745, 116) == grey && at(100, 240) == grey && at(980, 240) == grey);
}

void shows_only_the_asked_side()
{
    Rig r;
    r.unit(3, true);
    for (int i = 0; i < 5; i++) r.unit(3);
    EQUAL(r.dec.fed, 0);                               /* nothing asked: nothing decoded */
    r.s.show(Rig::side(Camera::Left), r.now);
    EQUAL(r.screen.shows, 0);                          /* not from what came before the ask */
    r.unit(3);
    EQUAL(r.screen.shows, 1);                          /* with the very next unit, the ones since the start decoded for it */
    EQUAL(r.dec.fed, 7);
    EQUAL(r.dec.pictures, 1);
    r.unit(3);
    EQUAL(r.screen.shows, 2);
    r.s.show(Rig::side(Camera::Right, 454), r.now);    /* the other side: the old picture is gone before a new one */
    CHECK(!r.screen.on);
    r.unit(3); r.unit(3);
    CHECK(!r.screen.on);                               /* the camera has not changed over yet */
    r.unit(4);
    CHECK(r.screen.on && r.screen.box.x == 454);
    r.s.hide();
    CHECK(!r.screen.on);
    const int fed = r.dec.fed;
    r.unit(4);
    EQUAL(r.dec.fed, fed);
}

void cameras_in_turn()
{
    Rig r;
    r.unit(7, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    for (int i = 0; i < 20; i++) r.unit(i % 2 ? 7 : 8);
    EQUAL(r.screen.shows, 10);
    EQUAL((int)r.s.stats().other, 10);
    /* front, rear, two in one, none: never */
    const int n = r.screen.shows;
    for (uint8_t v : {1, 2, 5, 6, 9, 10, 0, 77}) r.unit(v);
    EQUAL(r.screen.shows, n);
}

void every_picture_by_itself()
{
    Rig r;
    for (int i = 0; i < 5; i++) r.own(3);
    r.s.show(Rig::side(Camera::Left), r.now);
    r.own(3);
    EQUAL(r.screen.shows, 1);                          /* with the very next one, and nothing but it decoded */
    EQUAL(r.dec.fed, 1);
    CHECK(r.s.stats().alone && r.s.stats().sets);
    for (int i = 0; i < 9; i++) r.own(3);
    EQUAL(r.screen.shows, 10);
    EQUAL((int)r.s.stats().doubtful, 0);
    r.s.show(Rig::side(Camera::Right), r.now);         /* the camera unit takes a moment to change over */
    for (int i = 0; i < 3; i++) r.own(3);
    CHECK(!r.screen.on);
    r.own(4);
    CHECK(r.screen.on);                                /* its first one counts */
    EQUAL(r.screen.shows, 11);
    for (int i = 0; i < 20; i++) r.own(i % 2 ? 7 : 8); /* both in turn, and two in one picture */
    EQUAL(r.screen.shows, 21);
    for (int i = 0; i < 20; i++) r.own(i % 2 ? 9 : 10);
    EQUAL(r.screen.shows, 21);
    /* packets lost: that one is gone, and only that one */
    r.s.show(Rig::side(Camera::Right), r.now);
    r.own(4);
    const int n = r.screen.shows;
    r.seq++;
    r.own(4);
    EQUAL(r.screen.shows, n);
    r.own(4);
    EQUAL(r.screen.shows, n + 1);
    r.own(4, false);                                   /* (the sender left it out: whose picture it is, nothing says) */
    EQUAL(r.screen.shows, n + 1);
    r.own(4);
    EQUAL(r.screen.shows, n + 2);
    /* P pictures after it: they need an IDR one before them */
    r.s.show(Rig::side(Camera::Right), r.now);
    for (int i = 0; i < 20; i++) r.unit(4);
    EQUAL(r.screen.shows, n + 2);
    EQUAL(std::string(r.s.stats().why), std::string("something missing since the last whole start"));
    CHECK(!r.s.stats().alone);
    r.s.show(Rig::side(Camera::Right), r.now);
    r.own(4);
    EQUAL(r.screen.shows, n + 3);
    /* what a decoder may say with no IDR picture before: nothing to one that refers to no other */
    r.dec.damage = Picker::Refs;
    r.own(4);
    EQUAL(r.screen.shows, n + 4);
    EQUAL(r.s.stats().flags, 0x30u);
    r.dec.damage = Picker::Damaged;
    r.own(4);
    EQUAL(r.screen.shows, n + 4);
    EQUAL(std::string(r.s.stats().why), std::string("the decoder says it is damaged"));
    r.dec.damage = Picker::Whole;
    r.own(4);
    EQUAL(r.screen.shows, n + 5);
    /* a slice that is no I slice among them: it does refer to others */
    r.ts += 3000;
    r.packet({0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x3d, 0xa1}, false);
    r.packet({0x68, 0xce, 0x3c, 0x80}, false);
    r.packet(tag_nal(51, 4), false);
    r.packet({0x41, 0x88, 0x84, 1}, false);
    r.packet({0x41, 0x46, 0x80, 1}, true);             /* first_mb 1, slice_type 5: P */
    EQUAL(r.screen.shows, n + 5);
    /* without its parameter sets: not after a loss, for they may have been others */
    Rig q;
    q.own(3);
    q.s.show(Rig::side(Camera::Left), q.now);
    q.own(3);
    EQUAL(q.screen.shows, 1);
    q.ts += 3000;
    q.seq++;
    q.packet(tag_nal(51, 3), false);
    q.packet({0x41, 0x88, 0x84, 1}, true);
    q.ts += 3000;
    q.packet(tag_nal(51, 3), false);
    q.packet({0x41, 0x88, 0x84, 1}, true);
    EQUAL(q.screen.shows, 1);
    q.own(3);
    EQUAL(q.screen.shows, 2);
}

void goes_when_it_should()
{
    Rig r;
    r.unit(3, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    CHECK(r.screen.on);
    /* the stream stops: an old picture does not stay */
    r.s.show(Rig::side(Camera::Left), r.now);
    r.s.tick(r.now + Sidecam::kFreshMs);
    CHECK(r.screen.on);
    r.s.tick(r.now + Sidecam::kFreshMs + 1);
    CHECK(!r.screen.on);
    /* it goes on, the asks stop: gone with the lease */
    r.now += 500;
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    CHECK(r.screen.on);
    for (int i = 0; i < 44; i++) r.unit(3);
    CHECK(r.screen.on);
    for (int i = 0; i < 4; i++) r.unit(3);
    CHECK(!r.screen.on);
    CHECK(!r.s.asked());
    /* an ask after a pause of the stream does not show what is left from before it */
    Rig q;
    q.unit(3, true); q.unit(3);
    q.now += 60000;
    q.s.show(Rig::side(Camera::Left), q.now);
    q.s.tick(q.now);
    EQUAL(q.screen.shows, 0);
    EQUAL(q.dec.fed, 0);
}

void late_decoder_and_losses()
{
    Rig r;
    r.dec.late = 2;
    r.unit(3, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    for (int i = 0; i < 10; i++) r.unit(3);
    CHECK(r.screen.shows > 4);
    const int n = r.screen.shows;
    r.s.show(Rig::side(Camera::Right), r.now);
    r.unit(4); r.unit(4); r.unit(4); r.unit(4);
    EQUAL(r.screen.shows, n);                          /* could still be the left one's */
    r.unit(4);
    EQUAL(r.screen.shows, n + 1);
    /* packets lost: nothing until the next start */
    Rig q;
    q.unit(7, true);
    q.s.show(Rig::side(Camera::Left), q.now);
    q.unit(8); q.unit(7);
    EQUAL(q.screen.shows, 1);
    q.seq += 3;
    for (int i = 0; i < 20; i++) q.unit(i % 2 ? 7 : 8);
    EQUAL(q.screen.shows, 1);
    CHECK(!q.screen.on);
    EQUAL(std::string(q.s.stats().why), std::string("something missing since the last whole start"));
    q.unit(8, true); q.unit(7);
    EQUAL(q.screen.shows, 2);
    /* joined in the middle of a start, which no gap tells: its parameter sets came before that */
    Rig j;
    j.s.show(Rig::side(Camera::Left), j.now);
    j.ts += 3000;
    j.packet(tag_nal(51, 3), false);
    j.packet({0x65, 0x48, 0x80, 1}, true);
    for (int i = 0; i < 5; i++) j.unit(3);
    EQUAL(j.screen.shows, 0);
    j.unit(3, true);
    j.unit(3);
    CHECK(j.screen.on);
}

void which_start_counts_after_a_loss()
{
    /* the end of a unit lost, and with it... */
    auto after = [](bool sets, bool first_slice) {
        Rig r;
        r.unit(3, true);
        r.s.show(Rig::side(Camera::Left), r.now);
        r.unit(3);
        EQUAL(r.screen.shows, 1);
        r.ts += 3000;
        r.packet(tag_nal(51, 3), false);
        r.packet({0x41, 0x9a, 0x20, 1}, false);        /* its first slice; its other ones lost, and perhaps the next one's beginning */
        r.seq += 3;
        r.ts += 3000;
        if (sets) {
            r.packet({0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x3d, 0xa1}, false);
            r.packet({0x68, 0xce, 0x3c, 0x80}, false);
        }
        r.packet(tag_nal(51, 3), false);
        if (first_slice)
            r.packet({0x65, 0x88, 0x80, 1}, false);
        r.packet({0x65, 0x48, 0x80, 1}, true);
        r.unit(3);
        return r.screen.shows;
    };
    EQUAL(after(true, true), 2);                       /* ...nothing of the start after it: it counts */
    EQUAL(after(false, true), 1);                      /* ...its parameter sets, which may have been new */
    EQUAL(after(false, false), 1);                     /* ...a part of its picture too */
    /* a start lost in its middle */
    Rig q;
    q.unit(3, true);
    q.s.show(Rig::side(Camera::Left), q.now);
    q.unit(3);
    q.ts += 3000;
    q.packet({0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x3d, 0xa1}, false);
    q.packet({0x68, 0xce, 0x3c, 0x80}, false);
    q.packet(tag_nal(51, 3), false);
    q.seq++;
    q.packet({0x65, 0x48, 0x80, 1}, true);
    q.unit(3);
    EQUAL(q.screen.shows, 1);
    q.unit(3, true); q.unit(3);
    EQUAL(q.screen.shows, 2);
}

void no_old_picture()
{
    /* A decoder that holds two back gives out, after a pause of the stream, what came before it. */
    Rig r;
    r.dec.late = 2;
    r.unit(3, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    for (int i = 0; i < 8; i++) r.unit(3);
    const int n = r.screen.shows;
    CHECK(r.screen.on && n > 0);
    r.now += Sidecam::kFreshMs + 1;
    r.s.tick(r.now);
    CHECK(!r.screen.on);
    r.s.show(Rig::side(Camera::Left), r.now);
    for (int i = 0; i < 4; i++) {
        r.unit(3);
        EQUAL(r.screen.shows, n);                      /* it is from before the pause, or could be */
    }
    EQUAL((int)r.s.stats().old, 4);
    r.unit(3);
    EQUAL(r.screen.shows, n + 1);
    CHECK(r.screen.on);
}

void how_old_and_how_it_goes()
{
    Rig r;
    const Show left = Rig::side(Camera::Left);
    r.unit(3, true);
    r.s.show(left, r.now);
    r.unit(3);
    EQUAL(r.screen.shows, 1);
    EQUAL(r.dec.pictures, 1);
    /* behind: what waited long is decoded for the ones after it, and no time spent on its picture */
    const int fed = r.dec.fed;
    r.waited = Sidecam::kBehindMs + 1;
    r.unit(3);
    EQUAL(r.dec.fed, fed + 1);
    EQUAL(r.dec.pictures, 1);
    EQUAL(r.screen.shows, 1);
    /* the same while the screen has its hands full with the last one */
    r.waited = 0;
    r.busy = true;
    r.unit(3);
    EQUAL(r.dec.fed, fed + 2);
    EQUAL(r.screen.shows, 1);
    r.busy = false;
    /* the time it waited counts for how long the picture stays */
    r.waited = Sidecam::kBehindMs;
    r.unit(3);
    EQUAL(r.screen.shows, 2);
    r.s.show(left, r.now);
    r.s.tick(r.now + Sidecam::kFreshMs - Sidecam::kBehindMs);
    CHECK(r.screen.on);
    r.s.tick(r.now + Sidecam::kFreshMs - Sidecam::kBehindMs + 1);
    CHECK(!r.screen.on && !r.screen.soft);             /* old: at once */
    r.waited = 0;
    r.unit(3);
    CHECK(r.screen.on);
    r.s.show(Rig::side(Camera::Right), r.now);         /* the other side, another place: at once */
    CHECK(!r.screen.on && !r.screen.soft);
    r.s.show(left, r.now);
    r.unit(3);
    CHECK(r.screen.on);
    r.s.show(Rig::side(Camera::Left, 100), r.now);
    CHECK(!r.screen.on && !r.screen.soft);
    r.unit(3);
    CHECK(r.screen.on);
    r.s.hide();                                        /* the app is done: it may fade */
    CHECK(!r.screen.on && r.screen.soft);
    Show brief = left;
    brief.lease_ms = 200;
    r.s.show(brief, r.now);
    r.unit(3);
    CHECK(r.screen.on);
    r.s.tick(r.now + 250);                             /* the app is gone: the same */
    CHECK(!r.screen.on && r.screen.soft);
    /* a decoder that gives a picture out only long after its unit came: that is no picture any more */
    Rig q;
    q.dec.late = 2;
    q.unit(3, true);
    q.s.show(left, q.now);
    q.unit(3); q.unit(3);
    EQUAL(q.screen.shows, 1);
    q.now += Sidecam::kFreshMs;
    q.unit(3);
    EQUAL((int)q.s.stats().old, 1);
    EQUAL(q.screen.shows, 1);
}

void no_number_missing()
{
    Rig r;
    r.unit(3, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    EQUAL(r.screen.shows, 1);
    /* the same packet twice: no harm */
    r.s.datagram(r.last.data(), r.last.size(), r.now, r.now);
    r.unit(3);
    EQUAL(r.screen.shows, 2);
    /* a slice in pieces, of which the sender leaves out the last ones and goes on with the next picture, number by number:
     * that one copies from a picture that never was whole */
    r.ts += 3000;
    r.packet(tag_nal(51, 3), false);
    r.packet({0x5c, 0x81, 0x9a, 0x20, 1}, false);
    EQUAL((int)r.s.stats().gaps, 0);
    r.unit(3); r.unit(3);
    EQUAL((int)r.s.stats().gaps, 0);
    EQUAL(r.screen.shows, 2);
    r.unit(3, true); r.unit(3);
    EQUAL(r.screen.shows, 3);
}

void parameter_sets_sent_once()
{
    Rig r;
    r.unit(3, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    r.unit(3, true, false); r.unit(3);                 /* nothing lost: the ones from before still hold */
    EQUAL(r.screen.shows, 3);
    r.seq++;                                           /* a packet lost, perhaps with new ones in it */
    r.unit(3);
    r.unit(3, true, false); r.unit(3);
    EQUAL(r.screen.shows, 3);
    r.unit(3, true); r.unit(3);
    EQUAL(r.screen.shows, 4);
    /* joined where a start has none */
    Rig j;
    j.s.show(Rig::side(Camera::Left), j.now);
    j.unit(3, true, false); j.unit(3);
    EQUAL(j.screen.shows, 0);
}

void decoder_errors()
{
    Rig r;
    r.unit(3, true);
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    const int n = r.screen.shows;
    r.dec.fail = 2;
    r.unit(3); r.unit(3);
    EQUAL(r.s.stats().error, std::string("no"));
    for (int i = 0; i < 16; i++) { r.s.show(Rig::side(Camera::Left), r.now); r.unit(3); }
    EQUAL(r.screen.shows, n);                          /* what followed copies from what was not decoded */
    CHECK(!r.screen.on);
    r.unit(3, true);
    EQUAL(r.screen.shows, n);                          /* with the start itself it could still be the one before it */
    r.unit(3);
    EQUAL(r.screen.shows, n + 1);
    r.dec.fail = 1000;
    for (int i = 0; i < 12; i++) r.unit(3);
    const int resets = r.dec.resets;
    r.dec.fail = 0;
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    EQUAL(r.dec.resets, resets);                       /* given up: from the next start on */
    r.unit(3, true); r.unit(3);
    EQUAL(r.dec.resets, resets + 1);
    CHECK(r.screen.on);
}

void never_grows()
{
    Rig r;
    r.unit(3, true);
    for (int i = 0; i < 2000; i++) r.unit(3);          /* no start for over a minute */
    r.s.show(Rig::side(Camera::Left), r.now);
    r.unit(3);
    EQUAL(r.dec.fed, 0);
    r.unit(3, true);
    CHECK(!r.screen.on || r.screen.shows == 1);
    r.unit(3);
    CHECK(r.screen.on);
    /* asked all the time through a long stretch without a start: it goes on; asked anew after a break in it, the decoder
     * has missed units: it starts over, with the next start */
    for (int i = 0; i < 400; i++) { r.s.show(Rig::side(Camera::Left), r.now); r.unit(3); }
    CHECK(r.screen.on);
    r.s.hide();
    r.unit(4);
    r.s.show(Rig::side(Camera::Left), r.now);
    const int fed = r.dec.fed, resets = r.dec.resets;
    for (int i = 0; i < 20; i++) { r.s.show(Rig::side(Camera::Left), r.now); r.unit(3); }
    EQUAL(r.dec.fed, fed);
    CHECK(!r.screen.on);
    r.unit(3, true);
    EQUAL(r.dec.resets, resets + 1);
    CHECK(r.screen.on);
}

}  // namespace

int main()
{
    return run({{"the tag of every view, in both applications", tags},
                {"what is no tag of the camera unit", tags_not_ours},
                {"the tag of a whole access unit", tag_of_unit},
                {"a picture at once is its unit's", picker_exact},
                {"a late picture counts only when every unit it could be from agrees", picker_late},
                {"after damage nothing, until a whole start", picker_damaged},
                {"a picture that refers to no other counts by itself", picker_alone},
                {"which part of which camera", parts},
                {"cutting, turning over, levels, the frame line", cuts},
                {"soft edges and round corners", soft_edges},
                {"the sides dimmed under BMW's numbers", sides_under_the_numbers},
                {"the app's asks, and what is none", asks},
                {"the picture lies on the cluster as asked", lies_as_asked},
                {"only the asked side, at once, decoding only then", shows_only_the_asked_side},
                {"both cameras in turn in one stream", cameras_in_turn},
                {"every picture by itself, and never an IDR one", every_picture_by_itself},
                {"an old picture, a gone app, a stopped stream", goes_when_it_should},
                {"a late decoder, lost packets", late_decoder_and_losses},
                {"which start counts after a loss", which_start_counts_after_a_loss},
                {"no old picture from a decoder that holds some back", no_old_picture},
                {"how old a picture may be, and how it goes", how_old_and_how_it_goes},
                {"a loss without a number missing, and the same packet twice", no_number_missing},
                {"after a loss, only with the parameter sets sent again", parameter_sets_sent_once},
                {"a decoder that fails", decoder_errors},
                {"a stream without starts is not kept for ever", never_grows}});
}
