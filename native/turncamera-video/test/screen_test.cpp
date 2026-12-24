// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* What the cluster's renderer is told (car/screen.h), by a renderer that only
 * writes it down and answers what the test says. Run in a folder of its own:
 * its socket is there. */
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
#include <algorithm>

#include "check.h"
#include "log.h"
#include "port.h"
#include "screen.h"

using namespace sidecam;

namespace {

using Bytes = std::vector<uint8_t>;
const char *const kAt = "renderer.sock";

struct Renderer {
    struct Told {
        std::string op;          /* a message's, or "frame" */
        uint32_t ref = 0;
        cr::Json j;
        size_t pixels = 0;
        uint8_t first = 0;       /* a frame's first byte */
    };
    int listen = -1, fd = -1;
    std::string in;
    std::vector<Told> told;

    Renderer()
    {
        std::string err;
        listen = listen_at(kAt, &err);
        CHECK(listen >= 0);
    }
    ~Renderer()
    {
        gone();
        close(listen);
        unlink(kAt);
    }
    void gone()
    {
        if (fd >= 0)
            close(fd);
        fd = -1;
        in.clear();
    }
    void say(const std::vector<std::pair<std::string, std::string>> &kv)
    {
        const std::string m = cr::encode(cr::kJson, cr::json_object(kv));
        CHECK(write(fd, m.data(), m.size()) == (ssize_t)m.size());
    }
    void hello()
    {
        say({{"ev", "\"hello\""}, {"proto", "1"}, {"backend", "\"test\""}, {"targets", "\"map:1088x480\""}, {"repeat", "1"}, {"fresh_ms", "1"}});
    }
    void layer(uint32_t ref, const char *state) { say({{"ev", "\"layer\""}, {"ref", std::to_string(ref)}, {"state", cr::json_quote(state)}}); }
    void refuse(const char *op, uint32_t ref, const char *why)
    {
        say({{"ev", "\"error\""}, {"op", cr::json_quote(op)}, {"ref", std::to_string(ref)}, {"reason", cr::json_quote(why)}});
    }
    /* What came since: written down. Says whether anything did. */
    bool hear()
    {
        struct pollfd p = {fd < 0 ? listen : fd, POLLIN, 0};
        if (fd < 0 && poll(&p, 1, 0) > 0)
            fd = accept(listen, nullptr, nullptr);
        if (fd < 0)
            return false;
        std::vector<char> b(1 << 16);
        ssize_t n;
        size_t came = 0;
        for (; (n = recv(fd, b.data(), b.size(), MSG_DONTWAIT)) > 0; came += (size_t)n)
            in.append(b.data(), (size_t)n);
        size_t used = 0, len = 0;
        uint8_t type = 0;
        const char *body = nullptr;
        bool bad = false;
        while (cr::next_message(in.data(), in.size(), &used, &type, &body, &len, &bad)) {
            Told t;
            if (type == cr::kJson) {
                CHECK(cr::parse_json(std::string(body, len), &t.j));
                t.op = t.j["op"];
                t.ref = (uint32_t)atoi(t.j["ref"].c_str());
            } else {
                cr::FrameHeader h;
                CHECK(type == cr::kFrame && cr::parse_frame(body, len, &h));
                t.op = "frame";
                t.ref = h.ref;
                t.pixels = h.pixel_bytes;
                t.first = h.pixels[0];
            }
            told.push_back(t);
            in.erase(0, used);
        }
        CHECK(!bad);
        return came > 0;
    }
};

struct Rig {
    Renderer r;
    ClusterScreen s{kAt};
    int64_t now = clock_ms();
    const Box box{0, 0, 1088, 480};

    /* Both sides get ahead by ms; the time is the test's own. At each step all that was said is heard. */
    void pass(int ms, int step = 16)
    {
        for (int t = 0; t <= ms; t += step) {
            now += t ? step : 0;
            do
                s.poll(now);
            while (r.hear() || (r.fd >= 0 && s.wants_write()));
            s.poll(now);
        }
    }
    Rig() { meet(); }
    void meet()
    {
        for (int i = 0; i < 400 && r.fd < 0; i++)
            pass(16);
        CHECK(r.fd >= 0);
        r.hello();
        pass(0);
        r.told.clear();
    }
    void picture(uint8_t v = 100)
    {
        Bytes a(atlas_bytes(box.w, box.h), v);
        s.show(box, &a);
        pass(0);
    }
    std::vector<Renderer::Told> told()
    {
        std::vector<Renderer::Told> t;
        t.swap(r.told);
        return t;
    }
    /* A picture on the cluster, all of it seen. */
    uint32_t up()
    {
        picture();
        uint32_t ref = 0;
        std::vector<Renderer::Told> t = told();
        for (Renderer::Told &x : t)
            if (x.op == "layer" && x.j["kind"] == "video")
                ref = x.ref;
        CHECK(ref);
        r.layer(ref, "shown");
        pass(300);
        EQUAL(std::string(s.map()), std::string("shown"));
        r.told.clear();
        return ref;
    }
};

/* The messages of one kind, in the order they came. */
std::vector<Renderer::Told> only(const std::vector<Renderer::Told> &told, const char *op)
{
    std::vector<Renderer::Told> out;
    for (const Renderer::Told &t : told)
        if (t.op == op)
            out.push_back(t);
    return out;
}
/* The two layers a showing begins with: the ground, then the picture. */
std::vector<Renderer::Told> pair_of(const std::vector<Renderer::Told> &told)
{
    const std::vector<Renderer::Told> l = only(told, "layer");
    EQUAL(l.size(), (size_t)2);
    return l;
}
/* The opacities a layer was told, in order. */
std::vector<double> opacities(const std::vector<Renderer::Told> &told, uint32_t ref)
{
    std::vector<double> out;
    for (Renderer::Told t : told)
        if (t.op == "set" && t.ref == ref)
            out.push_back(atof(t.j["opacity"].c_str()));
    return out;
}
/* The last of them; -1: none. */
double opacity(const std::vector<Renderer::Told> &told, uint32_t ref)
{
    const std::vector<double> o = opacities(told, ref);
    return o.empty() ? -1 : o.back();
}

void comes_and_goes()
{
    Rig g;
    EQUAL(std::string(g.s.map()), std::string("hidden"));
    CHECK(g.told().empty());                           /* nothing on the cluster while nothing is asked */
    g.picture(77);
    std::vector<Renderer::Told> t = g.told(), l = pair_of(t);
    /* the ground, under the picture: made before it, of the same order, unseen yet */
    const uint32_t ground = l[0].ref, pic = l[1].ref;
    EQUAL(l[0].j["kind"], std::string("image"));
    EQUAL(l[1].j["kind"], std::string("video"));
    for (Renderer::Told &x : l) {
        EQUAL(x.j["target"], std::string("map"));
        EQUAL(x.j["class"], std::string("content"));
        EQUAL(atoi(x.j["z"].c_str()), 0);
        EQUAL(atof(x.j["opacity"].c_str()), 0.0);
        EQUAL(x.j["exclusive"], std::string("0"));
    }
    EQUAL(l[0].j["visible"], std::string("0"));
    CHECK(!l[0].j.count("w") && !l[0].j.count("h"));                              /* the whole target */
    EQUAL(l[0].j["x"] + "," + l[0].j["y"], std::string("0,0"));
    EQUAL(l[0].j["contend"], std::string("0"));
    EQUAL(l[1].j["contend"], std::string("1"));
    EQUAL(l[1].j["x"] + "," + l[1].j["y"] + "," + l[1].j["w"] + "x" + l[1].j["h"], std::string("0,0,1088x480"));
    EQUAL(l[1].j["vw"] + "x" + l[1].j["vh"], std::string("1088x480"));
    EQUAL(l[1].j["stall_ms"], std::string("1000"));
    EQUAL(l[1].j["fresh_ms"], std::string("300"));
    bool picture = false, black = false;
    for (const Renderer::Told &x : t) {
        picture = picture || (x.op == "frame" && x.ref == pic && x.pixels == atlas_bytes(1088, 480) && x.first == 77);
        black = black || (x.op == "frame" && x.ref == ground && x.pixels == 64 && x.first == 0);
    }
    CHECK(picture && black);
    g.pass(200);
    CHECK(opacities(g.told(), pic).empty());           /* not before the renderer says it is there */
    EQUAL(std::string(g.s.map()), std::string("waiting"));

    g.r.layer(pic, "shown");
    g.pass(300);
    t = g.told();
    for (const uint32_t ref : {ground, pic}) {         /* both in, together, smoothly */
        const std::vector<double> o = opacities(t, ref);
        CHECK(o.size() >= 8 && std::is_sorted(o.begin(), o.end()) && o.front() < 0.1);
        EQUAL(o.back(), 1.0);
        for (size_t i = 1; i < o.size(); i++)
            CHECK(o[i] - o[i - 1] < 0.2);
    }
    EQUAL(std::string(g.s.map()), std::string("shown"));
    g.pass(200);
    g.picture(78);
    t = g.told();
    EQUAL(t.size(), (size_t)1);                        /* from then on only pictures */
    EQUAL(t[0].op, std::string("frame"));

    g.s.hide(true);
    EQUAL(std::string(g.s.map()), std::string("hidden"));
    CHECK(g.s.busy());
    g.pass(300);
    t = g.told();
    const std::vector<double> o = opacities(t, pic);
    CHECK(o.size() >= 6 && std::is_sorted(o.rbegin(), o.rend()) && o.back() < 0.1);
    CHECK(t.size() >= 2 && t[t.size() - 2].op == "drop" && t[t.size() - 2].ref == ground);
    CHECK(t.back().op == "drop" && t.back().ref == pic && !g.s.busy());
}

void at_once()
{
    Rig g;
    const uint32_t pic = g.up();
    g.s.hide(false);
    g.r.hear();
    std::vector<Renderer::Told> t = g.told();
    EQUAL(t.size(), (size_t)2);
    CHECK(t[0].op == "drop" && t[1].op == "drop" && t[1].ref == pic);
    /* the next one has layers of its own: what these had never comes again */
    const uint32_t next = g.up();
    CHECK(next != pic);
    /* asked again while it fades out: the same */
    g.s.hide(true);
    g.pass(48);
    CHECK(g.s.busy());
    g.told();
    g.picture();
    t = g.told();
    CHECK(t.size() >= 4 && t[0].op == "drop" && t[1].op == "drop" && t[1].ref == next && t[2].op == "layer");
    CHECK(pair_of(t)[1].ref > next);
    /* another place: the same */
    Bytes a(atlas_bytes(336, 368), 1);
    g.s.show(Box{454, 72, 336, 368}, &a);
    g.pass(0);
    t = g.told();
    CHECK(t.size() >= 4 && t[0].op == "drop" && t[1].op == "drop");
    Renderer::Told p = pair_of(t)[1];
    EQUAL(p.j["x"] + "," + p.j["y"] + "," + p.j["w"] + "x" + p.j["h"], std::string("454,72,336x368"));
}

void in_the_way()
{
    Rig g;
    g.picture();
    std::vector<Renderer::Told> t = g.told();
    const uint32_t pic = pair_of(t)[1].ref;
    g.r.layer(pic, "waiting");
    g.pass(1000);
    EQUAL(std::string(g.s.map()), std::string("waiting"));
    g.pass(700);
    EQUAL(std::string(g.s.map()), std::string("blocked"));          /* another view in the cluster's centre */
    g.told();
    g.r.layer(pic, "shown");
    g.pass(300);
    EQUAL(opacity(g.told(), pic), 1.0);
    /* BMW takes the place for a moment: the ground goes with the picture, and both come in again */
    g.r.layer(pic, "waiting");
    g.pass(32);
    EQUAL(opacity(g.told(), pic), 0.0);
    g.r.layer(pic, "shown");
    g.pass(300);
    EQUAL(opacity(g.told(), pic), 1.0);
    /* no picture comes any more: the renderer takes it down, the ground must not stay */
    g.r.layer(pic, "stalled");
    g.pass(32);
    t = g.told();
    CHECK(!t.empty() && t[0].op == "set" && t[0].ref == pic - 1);
    for (Renderer::Told &x : t)
        if (x.ref == pic - 1)
            EQUAL(x.j["visible"], std::string("0"));
}

void refused()
{
    Rig g;
    std::string why;
    g.picture();
    std::vector<Renderer::Told> t = g.told();
    const uint32_t ground = pair_of(t)[0].ref, pic = pair_of(t)[1].ref;
    g.r.refuse("layer", ground, "no");                 /* without the ground it goes on */
    g.r.layer(pic, "shown");
    g.pass(300);
    EQUAL(std::string(g.s.fault(&why)), std::string());
    EQUAL(opacity(g.told(), pic), 1.0);
    g.r.refuse("layer", pic, "too many video buffers on the display");
    g.pass(16);
    CHECK(!g.s.busy());
    EQUAL(std::string(g.s.fault(&why)), std::string("refused"));
    EQUAL(why, std::string("too many video buffers on the display"));
    g.told();
    g.picture();
    CHECK(g.told().empty());                           /* not thirty times a second */
    g.pass(3000, 50);
    g.picture();
    CHECK(g.told().size() >= 4);
    EQUAL(std::string(g.s.fault(&why)), std::string());
}

void renderer_gone()
{
    Rig g;
    const uint32_t pic = g.up();
    std::string why;
    g.r.gone();
    g.pass(16);
    CHECK(!g.s.busy());
    EQUAL(std::string(g.s.fault(&why)), std::string());             /* a restart takes a moment */
    Bytes a(atlas_bytes(g.box.w, g.box.h), 1);
    g.s.show(g.box, &a);                               /* no renderer: no harm */
    CHECK(!g.s.busy());
    g.meet();                                          /* back: nothing of the old picture is made again */
    g.pass(32);
    CHECK(g.told().empty());
    CHECK(g.up() > pic);
    g.r.gone();
    for (int i = 0; i < 70; i++) {                     /* it comes and never answers */
        g.pass(50, 50);
        g.r.gone();
    }
    EQUAL(std::string(g.s.fault(&why)), std::string("renderer"));
}

void kept_off()
{
    Rig g;
    std::string why;
    g.r.say({{"ev", "\"quarantine\""}, {"reason", "\"lost the display\""}});
    g.pass(16);
    EQUAL(std::string(g.s.fault(&why)), std::string("held"));
    EQUAL(why, std::string("lost the display"));
}

}  // namespace

int main(int argc, char **argv)
{
    CHECK(argc != 2 || chdir(argv[1]) == 0);
    return run({{"it comes in and goes out, its ground with it", comes_and_goes},
                {"at once, and never a layer again", at_once},
                {"the cluster's place taken, and no pictures", in_the_way},
                {"refused", refused},
                {"the renderer gone and back", renderer_gone},
                {"kept off the display", kept_off}});
}
