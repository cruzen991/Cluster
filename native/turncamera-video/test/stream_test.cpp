// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The whole way of a picture on real H.264 (x264), in RTP packets, decoded by
 * ffmpeg's library: streams of a left camera (one colour), a right one
 * (another), of both in turn as the camera unit sends them, of one that
 * changes over without a new start, and of one that goes on with other
 * parameter sets. Packets are lost on the way, and the
 * decoder fills the holes from the picture before, which is an old one or the
 * other camera's. Whatever is shown all the same has to be, to the last pixel,
 * a picture of the asked side as the camera sent it.
 *
 *   stream_test gen <stream>             its raw pictures to stdout (test/streams.sh encodes them)
 *   stream_test run <folder> [<seeds>]   the checks, on <folder>/<stream>.h264; seeds: how many ways
 *                                        of losing packets are tried on each stream (24) */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <algorithm>
#include <atomic>
#include <exception>
#include <mutex>
#include <random>
#include <thread>

#include "av_decoder.h"
#include "camera.h"
#include "check.h"
#include "sidecam.h"

using namespace sidecam;

namespace {

const uint32_t W = 640, H = 240;
const uint8_t kU[2] = {80, 180}, kV[2] = {180, 80};        /* left, right */

/* Which camera each picture of a stream is from, as its tag names it. */
struct Stream {
    const char *name;
    int pictures;
    uint8_t (*view)(int);
    int first;                  /* its first picture's number */
};
uint8_t left_only(int) { return 3; }
uint8_t in_turn(int i) { return i % 2 ? 8 : 7; }
uint8_t changes(int i) { return i < 45 ? 3 : 4; }
const Stream kStreams[] = {{"left", 90, left_only, 0}, {"turn1", 120, in_turn, 0}, {"turn3", 120, in_turn, 0},
                           {"change", 90, changes, 0}, {"left_b", 90, left_only, 0}, {"turn_b", 120, in_turn, 0},
                           {"left_s", 90, left_only, 0}, {"turn_s", 120, in_turn, 0},      /* _b: B pictures, _s: four slices each */
                           {"loss", 30, in_turn, 0}, {"loss_s", 30, in_turn, 0},           /* a start every 6 */
                           {"param", 30, in_turn, 0}, {"param_a", 12, in_turn, 0}, {"param_b", 18, in_turn, 12}};   /* a, then b */
const Stream &stream(const std::string &name)
{
    for (const Stream &s : kStreams)
        if (name == s.name)
            return s;
    throw Failed("no stream " + name);
}
bool is_right(uint8_t view) { return view == 4 || view == 8; }

void gen(const Stream &s)
{
    Bytes p(W * H * 3 / 2);
    for (int i = s.first; i < s.first + s.pictures; i++) {
        const bool r = is_right(s.view(i));
        for (uint32_t y = 0; y < H; y++)
            for (uint32_t x = 0; x < W; x++) {
                /* a pattern of its own, and a car that moves over it */
                uint32_t v = r ? 60 + (x * 3 + y) % 90 : 180 - (x + y * 2) % 100;
                const uint32_t at = (uint32_t)(i * 6) % W;
                if (y > H / 3 && y < H * 2 / 3 && x >= at && x < at + 80)
                    v = r ? 220 : 30;
                p[y * W + x] = (uint8_t)v;
            }
        memset(&p[W * H], kU[r], W * H / 4);
        memset(&p[W * H * 5 / 4], kV[r], W * H / 4);
        CHECK(fwrite(p.data(), 1, p.size(), stdout) == p.size());
    }
    CHECK(fflush(stdout) == 0);
}

/* How much of a picture's colour is nearer to the other side's. */
double of_other(const uint8_t *u, const uint8_t *v, size_t pitch, uint32_t w, uint32_t h, bool right, uint32_t edge)
{
    size_t bad = 0, all = 0;
    for (uint32_t y = edge; y < h - edge; y++)
        for (uint32_t x = edge; x < w - edge; x++) {
            const int d = (int)u[y * pitch + x] - (int)v[y * pitch + x];      /* left: about -100, right: about +100 */
            all++;
            bad += right ? d < -40 : d > 40;
        }
    return (double)bad / (double)all;
}
const double kSome = 0.002;

/* Also counts the pictures that going by the last unit's tag alone would have shown with the other side in them. */
struct CountingDecoder : AvDecoder {
    int naive_wrong = 0;
    CountingDecoder()
    {
        each = [this](const uint8_t *au, size_t size, const AVFrame *f) {
            Tag t;
            tag_of_au(au, size, &t);
            if ((t.camera == Camera::Left || t.camera == Camera::Right) &&
                of_other(f->data[1], f->data[2], (size_t)f->linesize[1], W / 2, H / 2, t.camera == Camera::Right, 0) > kSome)
                naive_wrong++;
        };
    }
};

uint64_t hash_of(const Bytes &a)
{
    uint64_t h = 1469598103934665603u, w;
    size_t i = 0;
    for (; i + 8 <= a.size(); i += 8) {
        memcpy(&w, &a[i], 8);
        h = (h ^ w) * 0x9e3779b97f4a7c15u;
        h ^= h >> 29;
    }
    for (; i < a.size(); i++)
        h = (h ^ a[i]) * 1099511628211u;
    return h;
}
struct Eye : Screen {
    bool right = false, on = false;
    int shows = 0, wrong = 0;
    std::vector<uint64_t> news;         /* what came since it was last looked at */
    void show(const Box &b, Bytes *a) override
    {
        shows++;
        on = true;
        const uint8_t *u = a->data() + (size_t)b.w * b.h;
        wrong += of_other(u, u + b.w / 2, b.w, b.w / 2, b.h / 2, right, 1) > kSome;
        news.push_back(hash_of(*a));
    }
    void hide(bool) override { on = false; }
};

std::string g_dir;
unsigned g_seeds = 24;

/* A stream as the camera unit sends it: its units, each with its tag. */
struct Sender {
    std::vector<std::vector<Bytes>> units;      /* each unit's NAL units */
    std::vector<bool> rights;                   /* and whose picture it is */
    /* once: the parameter sets only where they are new, not with every start */
    explicit Sender(const Stream &s, bool once = false)
    {
        const std::vector<Bytes> aus = units_of(g_dir + "/" + s.name + ".h264");
        EQUAL(aus.size(), (size_t)s.pictures);
        const std::vector<int> which = pictures_of(aus);
        for (size_t i = 0; i < aus.size(); i++) {
            units.push_back(tagged(aus[i], s.view(which[i])));
            rights.push_back(is_right(s.view(which[i])));
        }
        Bytes last[2];
        for (std::vector<Bytes> &u : units)
            u.erase(std::remove_if(u.begin(), u.end(), [&](const Bytes &nal) {
                const unsigned type = nal[0] & 0x1f;
                if (!once || (type != 7 && type != 8))
                    return false;
                const bool again = last[type - 7] == nal;
                last[type - 7] = nal;
                return again;
            }), u.end());
    }

private:
    /* With B pictures the units come in decoding order: which picture each
     * is, as the decoder gives them in the order they show. */
    static std::vector<int> pictures_of(const std::vector<Bytes> &aus)
    {
        CountingDecoder d;
        std::vector<int> which(aus.size(), -1);
        int n = 0;
        for (size_t i = 0; i <= aus.size(); i++) {
            CHECK(i < aus.size() ? d.give(aus[i].data(), aus[i].size()) : d.give(nullptr, 0));
            while (avcodec_receive_frame(d.c, d.f) == 0)
                which[(size_t)d.f->pts - 1] = n++;
        }
        EQUAL((size_t)n, aus.size());
        return which;
    }
};

Show wanted(bool right, bool small)
{
    Show w;
    w.camera = right ? Camera::Right : Camera::Left;
    w.box.w = small ? 64 : 1088;                    /* the whole map, as the app asks for it */
    w.box.h = small ? 70 : 480;
    if (!small) {
        w.look.lit = 270;
        w.look.lit_w = 548;
    }
    w.cut.across = 30;
    return w;
}

struct Way {
    bool small = false;         /* a small box, for many runs */
    bool pairs = false;         /* a left and a right picture with one time stamp */
    bool marker = true;         /* the last packet of each picture is marked */
};

struct Run {
    CountingDecoder dec;
    Eye eye;
    Sidecam s{dec, eye};
    Way way;
    int64_t now = 1000;
    uint16_t seq = 65500;                       /* so that the numbers start again at 0 on the way */
    std::mt19937 rnd;
    double loss = 0;
    unsigned burst = 0;                         /* up to this many packets lost in a row */
    unsigned left = 0;
    int lose_from = -1, lose = 0;               /* or just these, by their number */
    int sent = 0;
    int lost = 0;

    explicit Run(const Way &w = Way()) : way(w) {}

    void packet(const Bytes &payload, bool marker, uint32_t ts)
    {
        const Bytes p = rtp(payload, marker && way.marker, seq++, ts);
        const int k = sent++;
        if (lose_from >= 0 && k >= lose_from && k < lose_from + lose) {
            lost++;
            return;
        }
        if (!left && loss > 0 && rnd() % 100000 < loss * 100000)
            left = burst ? 1 + rnd() % burst : 1;
        if (left) {
            left--;
            lost++;
            return;
        }
        s.datagram(p.data(), p.size(), now, now);
    }
    void send(const std::vector<Bytes> &nals, int i)
    {
        const uint32_t ts = (uint32_t)(way.pairs ? i / 2 : i) * 3000 + 5;
        payloads(nals, [&](const Bytes &payload, bool last) { packet(payload, last, ts); });
        now += 33;
        s.tick(now);
    }
    void ask(bool right)
    {
        eye.right = right;
        s.show(wanted(right, way.small), now);
    }
};

/* The pictures of one side as the camera sent them, by unit (0: the other side's): each unit given to a plain decoder,
 * nothing lost, nothing of the program but the cut. */
using Sent = std::vector<uint64_t>;
Sent sent_of(const Sender &tx, bool right, bool small)
{
    const Show w = wanted(right, small);
    CountingDecoder d;
    Cutter cutter;
    Bytes atlas;
    Part part;
    Sent out(tx.units.size(), 0);
    size_t n = 0;
    for (size_t i = 0; i <= tx.units.size(); i++) {
        Bytes au;
        if (i < tx.units.size())
            for (const Bytes &nal : tx.units[i]) {
                au.insert(au.end(), {0, 0, 0, 1});
                au.insert(au.end(), nal.begin(), nal.end());
            }
        CHECK(d.give(au.data(), au.size()));
        while (avcodec_receive_frame(d.c, d.f) == 0) {
            const size_t own = (size_t)d.f->pts - 1;
            n++;
            if (tx.rights[own] != right)
                continue;
            Planes p;
            p.y = d.f->data[0];
            p.u = d.f->data[1];
            p.v = d.f->data[2];
            p.y_pitch = (size_t)d.f->linesize[0];
            p.c_pitch = (size_t)d.f->linesize[1];
            p.w = W;
            p.h = H;
            CHECK(part_of(W, H, w.box.w, w.box.h, w.camera, w.cut, &part));
            cutter.cut(p, part, w.cut.mirror, true, w.box.w, w.box.h, w.look, &atlas);
            out[own] = hash_of(atlas);
        }
    }
    EQUAL(n, tx.units.size());
    return out;
}
/* Looks at what unit i brought: each picture is one of those, and not an old one (back: how many units late it may be). */
void look(Run &r, const Sent &sent, int i, int back, const std::string &what)
{
    for (uint64_t h : r.eye.news) {
        bool is = false;
        for (int k = i; k >= 0 && k >= i - back; k--)
            is = is || sent[(size_t)k] == h;
        if (!is)
            throw Failed(what + ": with unit " + std::to_string(i) + " a picture came on that was never sent like that" +
                         (r.eye.wrong ? ", with the other side in it" : ""));
    }
    r.eye.news.clear();
}

void one_camera()
{
    const Sender tx(stream("left"));
    Run r, q;
    for (int i = 0; i < 90; i++) {
        r.ask(false);
        r.send(tx.units[(size_t)i], i);
        q.ask(true);                            /* the other side asked: nothing of this one */
        q.send(tx.units[(size_t)i], i);
    }
    EQUAL(r.eye.shows, 90);
    EQUAL(r.eye.wrong, 0);
    EQUAL(q.eye.shows, 0);
    EQUAL(r.s.stats().w, W);
    EQUAL(r.s.stats().h, H);
    EQUAL(r.s.stats().start_every_ms, (int64_t)990);
    EQUAL(r.s.stats().first_ms, (int64_t)0);
}

void both_in_turn()
{
    for (const char *name : {"turn1", "turn3"}) {
        const Sender tx(stream(name));
        for (bool right : {false, true}) {
            Run r;
            for (int i = 0; i < 120; i++) {
                r.ask(right);
                r.send(tx.units[(size_t)i], i);
            }
            EQUAL(r.eye.wrong, 0);
            EQUAL(r.dec.naive_wrong, 0);
            /* every picture of the side, but those that start a sequence right after one of the other side */
            CHECK(r.eye.shows >= 56 && r.eye.shows <= 60);
        }
    }
}

void changes_over()
{
    const Sender tx(stream("change"));
    Run r;
    for (int i = 0; i < 90; i++) {
        r.ask(i >= 40);                         /* the signal comes a little before the camera has changed over */
        if (i == 40)
            CHECK(!r.eye.on);
        r.send(tx.units[(size_t)i], i);
        if (i >= 40)
            EQUAL(r.eye.on, i >= 45);
    }
    EQUAL(r.eye.wrong, 0);
    EQUAL(r.eye.shows, 40 + 45);
}

void asked_in_the_middle()
{
    const Sender tx(stream("turn3"));
    Run all, late, join;
    for (int i = 0; i < 59; i++) {
        all.ask(false);
        all.send(tx.units[(size_t)i], i);
        if (i == 51)
            late.ask(false);                    /* 52 is the next one of the left camera */
        EQUAL(late.dec.given, i <= 51 ? (int64_t)0 : (int64_t)(i - 30));
        late.send(tx.units[(size_t)i], i);
        if (i == 52) {
            CHECK(late.eye.on);
            EQUAL(late.s.stats().first_ms, (int64_t)33);
            CHECK(late.eye.news.back() == all.eye.news.back());     /* to the last pixel what it is without the wait */
        }
        if (i >= 10) {                          /* joined between two starts: nothing until the next one */
            join.ask(false);
            join.send(tx.units[(size_t)i], i);
            EQUAL(join.eye.on, i >= 30);
        }
    }
    EQUAL(late.eye.wrong + join.eye.wrong, 0);
    EQUAL(late.eye.shows, 4);
}

void late_pictures()
{
    const Sender tx(stream("left_b")), both(stream("turn_b"));
    Run r, q;
    for (int i = 0; i < 90; i++) {
        r.ask(false);
        r.send(tx.units[(size_t)i], i);
        q.ask(false);
        q.send(both.units[(size_t)i], i);
    }
    EQUAL(r.eye.wrong + q.eye.wrong, 0);
    CHECK(r.eye.shows > 60);
    CHECK(q.dec.naive_wrong > 20);              /* here the last unit's tag is another picture's */
}

/* On several threads; the first one that fails fails the test, and the others need not go on (failed). */
std::atomic<bool> failed(false);
void all_at_once(const std::vector<std::function<void()>> &jobs)
{
    std::atomic<size_t> next(0);
    std::mutex m;
    std::exception_ptr bad;
    failed = false;
    auto work = [&] {
        for (size_t i; !failed && (i = next++) < jobs.size();)
            try {
                jobs[i]();
            } catch (...) {
                std::lock_guard<std::mutex> g(m);
                if (!bad)
                    bad = std::current_exception();
                failed = true;
            }
    };
    std::vector<std::thread> t;
    for (unsigned n = std::min(6u, std::max(1u, std::thread::hardware_concurrency())); n; n--)
        t.emplace_back(work);
    for (std::thread &x : t)
        x.join();
    if (bad)
        std::rethrow_exception(bad);
}

/* Both cameras in turn, a start every 6 units: every way to lose packets once, from any packet of units 8 to 13 on, up to 12
 * in a row, and so before, over and after the start at 12. Among them are those no luck finds: the tag alone, one picture's end
 * with the next one's beginning, the parameter sets that are new from there on. The decoder keeps the damage to itself. */
void every_loss()
{
    struct Case {
        const char *name;
        bool once, pairs, marker;
    };
    const Case cases[] = {{"loss", false, false, true}, {"loss", false, false, false}, {"loss_s", false, false, true}, {"loss_s", false, false, false},
                          {"loss_s", false, true, true}, {"loss_s", false, true, false}, {"param", false, false, true}, {"param", false, false, false},
                          {"param", true, false, true}, {"param", true, false, false}};
    const int every = 6, all = 30;
    std::atomic<int> runs(0), shows(0);
    std::vector<std::function<void()>> jobs;
    for (const Case &c : cases)
        for (bool right : {false, true})
            jobs.push_back([=, &runs, &shows] {
                const Sender tx(stream(c.name), c.once);
                const Sent sent = sent_of(tx, right, true);
                const int first = c.once ? 0 : every;           /* sent once, they are only there */
                Way way;
                way.small = true;
                way.pairs = c.pairs;
                way.marker = c.marker;
                std::vector<int> unit_of;                       /* each packet */
                Run count(way);
                for (int i = first; i < all; i++) {
                    count.send(tx.units[(size_t)i], i);
                    unit_of.resize((size_t)count.sent, i);
                }
                for (int from = 0; unit_of[(size_t)from] <= 13; from++)
                    for (int n = 1; n <= 12 && unit_of[(size_t)from] >= 8 && !failed; n++) {
                        const std::string what = std::string(c.name) + (c.once ? " (sets once)" : "") + (right ? ", right" : ", left") +
                                                 (c.pairs ? ", one time for two" : "") + (c.marker ? "" : ", no marker") + ", lost from unit " +
                                                 std::to_string(unit_of[(size_t)from]) + " to " + std::to_string(unit_of[(size_t)(from + n - 1)]) +
                                                 ", packets " + std::to_string(from) + "-" + std::to_string(from + n - 1);
                        /* The first start that the loss cannot have touched: there it is back. */
                        const int back = (unit_of[(size_t)(from + n - 1)] + 1 + every) / every * every;
                        Run r(way);
                        r.dec.tells = false;
                        r.lose_from = from;
                        r.lose = n;
                        int before = 0;
                        for (int i = first; i < back + 4; i++) {
                            if (i == back)
                                before = r.eye.shows;
                            r.ask(right);
                            r.send(tx.units[(size_t)i], i);
                            look(r, sent, i, way.marker ? 0 : 1, what);
                        }
                        if (r.eye.shows == before && !c.once)
                            throw Failed(what + ": no picture after the start at " + std::to_string(back));
                        if (!r.eye.shows)                       /* it would prove nothing */
                            throw Failed(what + ": no picture at all");
                        runs++;
                        shows += r.eye.shows;
                    }
            });
    all_at_once(jobs);
    std::cout << "  " << runs << " ways to lose packets around a start: " << shows
              << " pictures shown, each exactly as sent, and back every time with the next start\n";
}

void packets_lost()
{
    std::atomic<int> naive(0), shows(0), lost(0), kept(0);
    std::vector<std::function<void()>> jobs;
    for (const char *name : {"left", "left_s", "turn1", "turn3", "turn_s", "change", "turn_b", "param"})
        for (bool right : {false, true})
            jobs.push_back([=, &naive, &shows, &lost, &kept] {
                const Sender tx(stream(name));
                const int n = stream(name).pictures;
                const bool b = !strcmp(name, "turn_b");
                const Sent sent = sent_of(tx, right, false);
                for (unsigned seed = right ? 1 : 2; seed <= g_seeds && !failed; seed += 2)
                    for (bool tells : {true, false}) {
                        Way way;
                        way.pairs = !strncmp(name, "turn", 4) && seed / 2 % 2;
                        way.marker = seed % 5 != 0;
                        Run r(way);
                        r.rnd.seed(seed);
                        r.loss = 0.002 * (1 + (seed - 1) % 12);
                        if ((seed - 1) / 12 % 2) {      /* one by one, then in bursts: up to some whole pictures */
                            r.loss /= 8;
                            r.burst = 40;
                        }
                        r.dec.tells = tells;
                        for (int i = 0; i < n; i++) {
                            r.ask(right);
                            r.send(tx.units[(size_t)i], i);
                            look(r, sent, i, (b ? 4 : 0) + (way.marker ? 0 : 1),
                                 std::string(name) + ", seed " + std::to_string(seed) + (tells ? "" : ", damage not told"));
                        }
                        EQUAL(r.eye.wrong, 0);
                        if (!b)
                            naive += r.dec.naive_wrong;
                        shows += r.eye.shows;
                        kept += (int)r.s.stats().doubtful;
                        lost += r.lost;
                    }
            });
    all_at_once(jobs);
    std::cout << "  " << lost << " packets lost: " << shows << " pictures shown, each exactly as sent, " << kept
              << " kept back; going by the tag alone " << naive << " would have had the other side in them\n";
    CHECK(naive > 0);                           /* else this test would prove nothing */
    CHECK(shows > 500);
}

}  // namespace

int main(int argc, char **argv)
{
    if (argc < 3)
        return 2;
    av_log_set_level(AV_LOG_QUIET);
    try {
        if (!strcmp(argv[1], "gen")) {
            gen(stream(argv[2]));
            return 0;
        }
    } catch (const std::exception &e) {
        std::cerr << e.what() << "\n";
        return 1;
    }
    g_dir = argv[2];
    if (argc > 3)
        g_seeds = (unsigned)atoi(argv[3]);
    return run({{"one camera: all of it, and nothing of it for the other side", one_camera},
                {"both in turn in one stream", both_in_turn},
                {"the camera changes over without a new start", changes_over},
                {"asked in the middle: the picture with the next unit", asked_in_the_middle},
                {"pictures that come out late", late_pictures},
                {"every way to lose packets around a start", every_loss},
                {"packets lost all the time: what is shown is exactly what was sent", packets_lost}});
}
