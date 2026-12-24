// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The head unit's decoder as the program uses it (car/decoder.h), on a
 * stand-in for its library (vendor/waze-on-cluster/fake_msdk.h). */
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "check.h"
#include "decoder.h"
#include "fake_msdk.h"

using namespace sidecam;

namespace {

using Picture = VideoDecoder::Picture;

std::string g_dir;

struct Rig {
    CarDecoder d{"/dev/null"};
    std::vector<Picture> got;
    std::vector<uint8_t> lumas;
    std::string err;

    Rig()
    {
        fake_msdk::calls.clear();
        fake_msdk::delay = 0;
        fake_msdk::swallow = fake_msdk::damaged = 0;
        fake_msdk::damaged_as = 1;
        fake_msdk::gpu_fault = fake_msdk::GpuFault();
    }
    bool feed(const char *sps, bool idr, uint8_t content, bool picture = true)
    {
        const std::string au = fake_msdk::access_unit(sps, idr, content);
        return d.feed((const uint8_t *)au.data(), au.size(), picture, [this](const Picture &p) {
            got.push_back(p);
            lumas.push_back(p.planes.y[(p.planes.h - 1) * p.planes.y_pitch + p.planes.w - 1]);
        }, &err);
    }
};

void pictures()
{
    Rig r;
    EQUAL(std::string(r.d.name()), std::string());             /* nothing open before it is needed */
    CHECK(fake_msdk::calls.empty());
    CHECK(r.feed("1280x480", true, 40));
    EQUAL(std::string(r.d.name()), std::string("msdk"));
    EQUAL(r.got.size(), (size_t)1);
    EQUAL(r.got[0].planes.w, 1280u);
    EQUAL(r.got[0].planes.h, 480u);
    EQUAL((int)r.lumas[0], 40);
    EQUAL(r.got[0].held, 0);
    CHECK(r.got[0].damage == Picker::Whole && !r.got[0].flags);
    /* for what refers to it only */
    CHECK(r.feed(nullptr, false, 41, false));
    EQUAL(r.got.size(), (size_t)1);
    /* the same picture again is a picture: the car stands still, the video does not */
    CHECK(r.feed(nullptr, false, 42));
    CHECK(r.feed(nullptr, false, 42));
    CHECK(r.feed(nullptr, false, 42));
    EQUAL(r.got.size(), (size_t)4);
    EQUAL((int)r.lumas[3], 42);
    EQUAL(fake_msdk::count("init 1280x480"), 1);
    /* what the decoder itself says of a picture is passed on */
    fake_msdk::damaged = 43;
    CHECK(r.feed(nullptr, false, 43));
    CHECK(r.got.back().damage == Picker::Damaged && r.got.back().flags == 1);
    CHECK(r.feed(nullptr, false, 44));
    CHECK(r.got.back().damage == Picker::Whole && !r.got.back().flags);
    /* only what it refers to; with damage of its own, that counts */
    for (const unsigned as : {0x10u, 0x20u, 0x30u, 0x12u}) {
        fake_msdk::damaged_as = (uint16_t)as;
        CHECK(r.feed(nullptr, false, 43));
        EQUAL(r.got.back().flags, as);
        CHECK(r.got.back().damage == (as == 0x12 ? Picker::Damaged : Picker::Refs));
    }
}

/* A G05's camera unit: never an IDR picture, and the same parameter sets with every one. */
void sets_with_every_picture()
{
    Rig r;
    for (int i = 0; i < 20; i++)
        CHECK(r.feed("1280x480", false, (uint8_t)(20 + i)));
    EQUAL(r.got.size(), (size_t)20);
    for (size_t i = 0; i < 20; i++) {
        EQUAL((int)r.lumas[i], 20 + (int)i);
        EQUAL(r.got[i].held, 0);
    }
    EQUAL(fake_msdk::count("init 1280x480"), 1);               /* one sequence all the time */
}

void held_back()
{
    Rig r;
    fake_msdk::delay = 2;
    for (int i = 0; i < 5; i++)
        CHECK(r.feed(i ? nullptr : "1280x480", !i, (uint8_t)(50 + i)));
    EQUAL(r.got.size(), (size_t)3);
    for (size_t i = 0; i < 3; i++) {
        EQUAL((int)r.lumas[i], 50 + (int)i);
        EQUAL(r.got[i].held, 2);                               /* it says which unit a picture is of */
    }
    r.d.reset();                                               /* what it still holds never comes out */
    for (int i = 0; i < 3; i++)
        CHECK(r.feed(i ? nullptr : "1280x480", !i, (uint8_t)(60 + i)));
    for (size_t i = 3; i < r.lumas.size(); i++)
        CHECK(r.lumas[i] >= 60);
}

void closed()
{
    Rig r;
    CHECK(r.feed("1280x480", true, 40));
    r.d.close();
    EQUAL(std::string(r.d.name()), std::string());
    r.d.close();
    r.d.reset();
    r.got.clear();
    r.feed(nullptr, false, 41);                                /* open again, and it waits for a whole start */
    CHECK(r.got.empty());
    CHECK(r.feed("1280x480", true, 43));
    EQUAL(r.got.size(), (size_t)1);
    EQUAL((int)r.lumas.back(), 43);
}

void not_there()
{
    Rig r;
    const std::string card = g_dir + "/renderD128", away = g_dir + "/away";
    rename(card.c_str(), away.c_str());                        /* there from an earlier time */
    if (symlink("/dev/null", away.c_str()) != 0) {}
    CarDecoder none(card, 300);
    const std::string au = fake_msdk::access_unit("1280x480", true, 40);
    const VideoDecoder::Sink sink = [](const Picture &) { throw Failed("a picture out of nothing"); };
    CHECK(!none.feed((const uint8_t *)au.data(), au.size(), true, sink, &r.err));
    CHECK(!r.err.empty());
    const std::string first = r.err;
    r.err.clear();
    CHECK(!none.feed((const uint8_t *)au.data(), au.size(), true, sink, &r.err));
    EQUAL(r.err, first);                                       /* the reason stays there to be told */
    EQUAL(std::string(none.name()), std::string());
    /* it comes late: found, but not looked for at every picture */
    CHECK(rename(away.c_str(), card.c_str()) == 0);
    CHECK(!none.feed((const uint8_t *)au.data(), au.size(), true, sink, &r.err));
    usleep(350 * 1000);
    size_t n = 0;
    CHECK(none.feed((const uint8_t *)au.data(), au.size(), true, [&](const Picture &) { n++; }, &r.err));
    EQUAL(n, (size_t)1);
    CHECK(rename(card.c_str(), away.c_str()) == 0);
}

}  // namespace

int main(int argc, char **argv)
{
    g_dir = argc > 1 ? argv[1] : ".";                          /* for a link to a decoder that is not there at first */
    return run({{"pictures", pictures}, {"the parameter sets with every picture", sets_with_every_picture}, {"held back", held_back}, {"closed and open again", closed}, {"not there", not_there}});
}
