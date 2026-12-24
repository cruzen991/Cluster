// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The whole program between the ends it has in the car: the cluster renderer
 * itself (cluster-render's host_service: its real service over a display of
 * its own), a navigation on the map area that draws as Waze does, a camera
 * unit that sends H.264 in RTP packets on the pretend media bus
 * (fake_avb.cpp), the app on the socket, and a starter that does what its
 * systemd units do: the socket is there first, the first connection starts
 * the program, and a failure starts it again.
 *
 *   program_test <folder> <host_service> <program> <stream.h264> [<scene>]
 *
 * The folder is for its sockets and files. Everything goes at its real speed. */
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>
#include <algorithm>
#include <sstream>

#include "camera.h"
#include "check.h"
#include "cluster_render/client.h"
#include "log.h"
#include "port.h"

using namespace sidecam;

namespace {

std::string g_renderer, g_program, g_stream;

/* Not for the programs it starts: one that had the other end too would never see an end. */
int own(int fd)
{
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    return fd;
}

struct Child {
    pid_t pid = -1;
    int in = -1;
    int code = -1;                      /* how the last one ended */

    /* listen: given to it as systemd does, or -1 */
    void start(const std::vector<std::string> &args, const std::vector<std::pair<std::string, std::string>> &env, int listen)
    {
        int p[2];
        CHECK(pipe(p) == 0);
        own(p[1]);
        pid = fork();
        CHECK(pid >= 0);
        if (!pid) {
            dup2(p[0], 0);
            close(p[0]);
            for (const auto &e : env)
                setenv(e.first.c_str(), e.second.c_str(), 1);
            if (listen >= 0) {
                if (listen != 3)
                    dup2(listen, 3);
                else
                    fcntl(3, F_SETFD, 0);
                setenv("LISTEN_FDS", "1", 1);
                setenv("LISTEN_PID", std::to_string(getpid()).c_str(), 1);
            }
            std::vector<char *> a;
            for (const std::string &s : args)
                a.push_back(const_cast<char *>(s.c_str()));
            a.push_back(nullptr);
            execv(a[0], a.data());
            _exit(127);
        }
        close(p[0]);
        in = p[1];
    }
    bool running()
    {
        int st = 0;
        if (pid > 0 && waitpid(pid, &st, WNOHANG) == pid) {
            code = WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
            pid = -1;
            close(in);
            in = -1;
        }
        return pid > 0;
    }
    void say(const std::string &line) { CHECK(write(in, (line + "\n").data(), line.size() + 1) == (ssize_t)line.size() + 1); }
    ~Child()
    {
        if (running()) {
            kill(pid, SIGKILL);
            waitpid(pid, nullptr, 0);
        }
    }
};

/* "name":value of a state line, as it stands, without quotes. */
std::string field(const std::string &line, const std::string &name)
{
    const size_t at = line.find("\"" + name + "\":");
    if (at == std::string::npos)
        return "";
    size_t from = at + name.size() + 3;
    if (line[from] != '"')
        return line.substr(from, line.find_first_of(",}", from) - from);
    size_t to = ++from;
    while (to < line.size() && line[to] != '"')
        to += line[to] == '\\' ? 2 : 1;
    return line.substr(from, to - from);
}

struct App {
    int fd = -1;
    std::string in, state;              /* the last state line */
    std::vector<std::string> all;
    std::string asks;                   /* renewed as the app does; empty: nothing asked */
    int64_t renew_ms = 0;

    App()
    {
        struct sockaddr_un at;
        memset(&at, 0, sizeof at);
        at.sun_family = AF_UNIX;
        strcpy(at.sun_path, "app.sock");
        fd = own(socket(AF_UNIX, SOCK_STREAM, 0));
        CHECK(connect(fd, (struct sockaddr *)&at, sizeof at) == 0);
        fcntl(fd, F_SETFL, O_NONBLOCK);
        say("{\"op\":\"hello\",\"v\":1,\"app\":\"mx_turncamera\"}");
    }
    ~App() { leave(); }
    App(const App &) = delete;
    App &operator=(const App &) = delete;
    void leave()
    {
        if (fd >= 0)
            close(fd);
        fd = -1;
    }
    void say(const std::string &line)
    {
        const std::string l = line + "\n";
        if (write(fd, l.data(), l.size()) != (ssize_t)l.size())
            leave();
    }
    void show(const std::string &side)
    {
        asks = "{\"op\":\"show\",\"camera\":\"" + side +
               "\",\"lease\":1500,\"box\":{\"x\":0,\"y\":0,\"w\":1088,\"h\":480},"
               "\"lit\":{\"x\":270,\"w\":548},\"zoom\":100,\"across\":0,\"down\":50,\"mirror\":true}";
        say(asks);
        renew_ms = clock_ms() + 400;
    }
    void hide()
    {
        asks.clear();
        say("{\"op\":\"hide\"}");
    }
    void pump(int64_t now)
    {
        if (fd < 0)
            return;
        if (!asks.empty() && now >= renew_ms) {
            say(asks);
            renew_ms = now + 400;
        }
        char b[4096];
        ssize_t n;
        while ((n = read(fd, b, sizeof b)) > 0)
            in.append(b, (size_t)n);
        if (n == 0)
            leave();
        for (size_t end; (end = in.find('\n')) != std::string::npos; in.erase(0, end + 1)) {
            state = in.substr(0, end);
            all.push_back(state);
        }
    }
    std::string get(const char *name) const { return field(state, name); }
    bool on(const char *side) const { return get("shown") == "true" && get("map") == "shown" && get("camera") == side; }
};

/* 30 pictures a second, whether anyone listens or not. */
struct CameraUnit {
    std::vector<Bytes> units;
    int fd = own(socket(AF_UNIX, SOCK_DGRAM, 0));
    bool sends = true;
    uint8_t view = 3;
    size_t i = 0;
    uint16_t seq = 65000;
    uint32_t ts = 1;
    int64_t next_ms = 0;
    uint64_t sent = 0;
    double cost = 0;                    /* bytes */

    CameraUnit() : units(units_of(g_stream)) { fcntl(fd, F_SETFL, O_NONBLOCK); }
    ~CameraUnit() { close(fd); }
    /* Another camera: it begins with a whole picture, as each 30th here is one. */
    void turn_to(uint8_t v)
    {
        view = v;
        i = 0;
    }
    void pump(int64_t now)
    {
        if (now < next_ms)
            return;
        next_ms = std::max(next_ms + 33, now - 33);
        if (!sends)
            return;
        struct sockaddr_un at;
        memset(&at, 0, sizeof at);
        at.sun_family = AF_UNIX;
        strcpy(at.sun_path, "bus.sock");
        payloads(tagged(units[i], view), [&](const Bytes &payload, bool last) {
            const Bytes p = rtp(payload, last, seq++, ts);
            for (int again = 0; again < 200; again++) {
                if (sendto(fd, p.data(), p.size(), 0, (struct sockaddr *)&at, sizeof at) >= 0 || (errno != ENOBUFS && errno != EAGAIN))
                    break;
                usleep(200);
            }
            cost += (double)p.size();
        });
        ts += 3000;
        i = (i + 1) % units.size();
        sent++;
    }
};

/* A layer as the renderer lists it. */
struct Layer {
    unsigned id = 0;
    std::string kind, app, state;
    int z = 0;
    uint64_t kb = 0, hidden = 0;
    uint64_t frames = 0;                /* taken from its program: sent on, with nothing new in them, or a newer one came first */
    uint64_t sent = 0, same = 0, quiet = 0, late = 0;      /* of them: sent on; nothing new; hardly anything new; a newer one came first */
    uint64_t packed = 0;                /* sent on in coarser colours, for lack of room on the way to the cluster */
};

/* What a video's line says became of its pictures. */
void count(const std::string &line, Layer *l)
{
    const size_t kb = line.find(" KB,"), h = line.find(" tiles left hidden"), p = line.find(" packed,");
    unsigned long long n[4] = {0, 0, 0, 0};
    sscanf(line.c_str(), " %llu sent, %llu unchanged, %llu within threshold, %llu superseded", n, n + 1, n + 2, n + 3);
    l->frames = n[0] + n[1] + n[2] + n[3];
    l->sent = n[0];
    l->same = n[1];
    l->quiet = n[2];
    l->late = n[3];
    if (kb != std::string::npos)
        l->kb = strtoull(line.c_str() + line.rfind(' ', kb - 1), nullptr, 10);
    if (p != std::string::npos)
        l->packed = strtoull(line.c_str() + line.rfind(' ', p - 1), nullptr, 10);
    if (h != std::string::npos)
        l->hidden = strtoull(line.c_str() + line.rfind(' ', h - 1), nullptr, 10);
}

struct Navigation {
    cr::Client c{"waze-on-cluster", "./cluster.sock"};
    uint32_t map = 0, card = 0, hud = 0;
    std::string map_state, card_state, hud_state;
    std::string status;
    uint64_t statuses = 0;
    int64_t next_ms = 0;
    uint64_t id = 0;

    /* both: its map on the head-up display too. */
    explicit Navigation(bool both)
    {
        cr::LayerOptions lo;
        lo.target = "map";
        cr::VideoOptions vo;
        vo.w = 1088;
        vo.h = 480;
        map = c.video(lo, vo);
        lo.z = 1;
        lo.x = 364;
        lo.y = 16;
        lo.w = 360;
        lo.h = 56;
        cr::ImageOptions io;
        io.w = 360;
        io.h = 56;
        card = c.image(lo, io);
        if (both) {
            lo = cr::LayerOptions();
            lo.target = "hud";
            lo.x = 174;
            lo.y = 140;
            lo.w = vo.w = 452;
            lo.h = vo.h = 200;
            vo.fps = 10;
            hud = c.video(lo, vo);
        }
        c.on_layer = [this](uint32_t ref, const std::string &state, const std::string &) {
            (ref == map ? map_state : ref == card ? card_state : hud_state) = state;
        };
        c.on_status = [this](const std::string &text) {
            status = text;
            statuses++;
        };
        const Bytes px(360 * 56 * 4, 200);
        c.pixels(card, {}, px.data(), px.size());
    }
    void pump(int64_t now)
    {
        c.poll(now);
        if (now < next_ms)
            return;
        next_ms = std::max(next_ms + 33, now - 33);
        if (!c.connected())
            return;
        id++;
        moves(map, 1088 * 480 * 3 / 2);
        if (hud && id % 3 == 0)
            moves(hud, 452 * 200 * 3 / 2);
    }
    /* A map that moves: all of it is another with each picture. */
    void moves(uint32_t ref, size_t size)
    {
        Bytes a(size);
        for (size_t i = 0; i < a.size(); i++)
            a[i] = (uint8_t)((i / 7 + id * 5) & 0xf8);
        c.frame(ref, &a, id);
    }
    /* The videos on one target that the renderer draws as one, as a layer. */
    Layer composed() const
    {
        Layer l;
        const size_t at = status.find(" videos composed into one "), from = status.find("composed; ", at);
        if (at == std::string::npos || from == std::string::npos)
            throw Failed("nothing composed:\n" + status);
        count(status.substr(from + 9, status.find('\n', from) - from - 9), &l);
        return l;
    }
    std::vector<Layer> layers(const char *target = "map") const
    {
        std::vector<Layer> out;
        const std::string form = std::string("layer %u %31s of %63s on ") + target + ", content z %d: %31s";
        bool ours = false;              /* the last line said was a layer of this target */
        std::istringstream in(status);
        std::string line;
        while (std::getline(in, line)) {
            char kind[32], app[64], state[32];
            Layer l;
            if (sscanf(line.c_str(), form.c_str(), &l.id, kind, app, &l.z, state) == 5) {
                l.kind = kind;
                l.app = app;
                l.state = state;
                out.push_back(l);
                ours = true;
            } else if (line.compare(0, 2, "  ") != 0) {
                ours = false;
            } else if (ours && out.back().kind == "video" && line.find(" sent, ") != std::string::npos) {
                count(line, &out.back());
            }
        }
        return out;
    }
};

struct World {
    int listen = -1;
    Child renderer, program;
    Navigation waze;
    CameraUnit camera;
    std::vector<App *> apps;
    int64_t again_ms = 0;
    int starts = 0;
    bool starter = true;

    explicit World(bool hud = false) : waze(hud)
    {
        for (const char *f : {"hang", "slow", "samples/stream.h264"})
            if (access(f, F_OK) == 0)
                CHECK(rename(f, (std::string(f) + ".old").c_str()) == 0);
        std::string err;
        listen = listen_at("app.sock", &err);
        CHECK(listen >= 0);
        own(listen);
        render();
        CHECK(until([&] { return waze.map_state == "shown" && waze.card_state == "shown"; }, 5000));
    }
    ~World()
    {
        close(listen);
    }
    void render()
    {
        renderer.start({g_renderer, "./cluster.sock"}, {}, -1);
    }
    void start()
    {
        starts++;
        program.start({g_program, "--render", "./cluster.sock", "--stream", "cameras", "--samples", "samples", "--idle", "1500"},
                      {{"FAKE_AVB", "bus.sock"}}, listen);
    }
    void step()
    {
        const int64_t now = clock_ms();
        if (starter && !program.running()) {
            struct pollfd p = {listen, POLLIN, 0};
            if (program.code > 0 && !again_ms)
                again_ms = now + 300;                          /* RestartSec, shorter */
            if (again_ms ? now >= again_ms : poll(&p, 1, 0) > 0) {
                again_ms = 0;
                program.code = -1;
                start();
            }
        }
        camera.pump(now);
        waze.pump(now);
        for (App *a : apps)
            a->pump(now);
        usleep(1500);
    }
    void pump(int ms)
    {
        for (const int64_t end = clock_ms() + ms; clock_ms() < end;)
            step();
    }
    bool until(const std::function<bool()> &f, int ms)
    {
        for (const int64_t end = clock_ms() + ms; clock_ms() < end;) {
            step();
            if (f())
                return true;
        }
        return false;
    }
    /* What the renderer has on the map area now. */
    std::vector<Layer> layers()
    {
        const uint64_t had = waze.statuses;
        waze.c.request_status();
        CHECK(until([&] { return waze.statuses > had; }, 2000));
        return waze.layers();
    }
    std::vector<Layer> ours()
    {
        std::vector<Layer> l = layers();
        l.erase(std::remove_if(l.begin(), l.end(), [](const Layer &x) { return x.app != "turncamera-video"; }), l.end());
        return l;
    }
    Layer map()
    {
        for (const Layer &l : layers())
            if (l.app == "waze-on-cluster" && l.kind == "video")
                return l;
        throw Failed("no map:\n" + waze.status);
    }
};

void note(const std::string &s) { std::cout << "  " << s << std::endl; }

/* Both layers there and seen; the picture's. */
Layer seen(World &w)
{
    const std::vector<Layer> l = w.ours();
    if (l.size() != 2 || l[0].kind != "image" || l[1].kind != "video" || l[0].state != "shown" || l[1].state != "shown")
        throw Failed("not both on the cluster:\n" + w.waze.status);
    return l[1];
}

/* What became of the pictures between two looks at a layer. */
std::string became(const Layer &a, const Layer &b)
{
    const auto n = [](uint64_t from, uint64_t to, const char *what) { return std::to_string(to - from) + what; };
    return n(a.frames, b.frames, " given to the renderer, ") + n(a.sent, b.sent, " sent on to the display (") + n(a.packed, b.packed, " in coarser colours), ") +
           n(a.same, b.same, " the same as before, ") + n(a.quiet, b.quiet, " hardly another, ") + n(a.late, b.late, " overtaken");
}

void picture()
{
    World w;
    App app;
    w.apps = {&app};
    CHECK(w.until([&] { return !app.state.empty(); }, 3000));
    EQUAL(app.get("map"), std::string("hidden"));
    CHECK(w.until([&] { return app.get("packets") != "0"; }, 4000));      /* on the bus, and nothing on the cluster for it */
    EQUAL(app.get("fault"), std::string());
    EQUAL(app.get("decoded"), std::string("0"));
    CHECK(w.ours().empty());
    const Layer before = w.map();
    w.pump(1000);
    const uint64_t alone = w.map().kb - before.kb;

    const int64_t asked = clock_ms();
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    note("asked -> on the cluster: " + std::to_string(clock_ms() - asked) + " ms, with a whole picture every second");
    w.pump(500);                                               /* faded in, and the map under it at rest */
    const Layer pic = seen(w);
    const Layer map = w.map();
    w.pump(2000);
    const Layer pic2 = seen(w), map2 = w.map();
    note("KB in 2 s: the map alone " + std::to_string(2 * alone) + ", then the picture " + std::to_string(pic2.kb - pic.kb) +
         " and the map " + std::to_string(map2.kb - map.kb));
    note("pictures in 2 s: " + became(pic, pic2));
    EQUAL(pic2.id, pic.id);
    CHECK(pic2.frames - pic.frames > 50 && pic2.frames - pic.frames < 70);
    EQUAL(map2.state, std::string("shown"));                   /* it is under the ground, not taken down */
    CHECK(map2.kb - map.kb < 60 && map2.hidden > map.hidden);  /* and costs nothing there */
    EQUAL(w.waze.card_state, std::string("shown"));            /* the next turn stays readable */
    const double fps = atof(app.get("fps").c_str());
    CHECK(fps > 24 && fps < 34);
    EQUAL(app.get("size"), std::string("640x240"));
    EQUAL(app.get("doubtful"), std::string("0"));

    app.hide();
    CHECK(w.until([&] { return app.get("shown") == "false" && app.get("map") == "hidden"; }, 100));
    w.pump(300);
    CHECK(w.ours().empty());
    const Layer after = w.map();
    w.pump(1000);
    CHECK(w.map().kb - after.kb > alone / 2);                  /* the map is back, moving */
}

void sides()
{
    World w;
    App app;
    w.apps = {&app};
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(400);
    const Layer left = seen(w);
    /* the other signal: the app asks at once, the camera unit needs a while */
    app.all.clear();
    app.show("right");
    w.pump(250);
    CHECK(w.ours().empty());                                   /* the left one is gone, not kept until the right one comes */
    for (const std::string &s : app.all)
        CHECK(field(s, "shown") != "true" || s == app.all[0]);
    w.camera.turn_to(4);
    const int64_t turned = clock_ms();
    CHECK(w.until([&] { return app.on("right"); }, 4000));
    note("the other camera sends -> on the cluster: " + std::to_string(clock_ms() - turned) + " ms");
    w.pump(400);
    CHECK(seen(w).id > left.id);                               /* layers of its own */
    /* the camera unit turns away by itself (reverse, the camera button) */
    w.camera.turn_to(2);
    CHECK(w.until([&] { return app.get("shown") == "false"; }, 700));
    w.pump(100);
    CHECK(w.ours().empty());
    EQUAL(app.get("camera"), std::string("rear"));
}

void who_asks()
{
    World w;
    App app;
    w.apps = {&app};
    /* the app hangs: nobody renews */
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    app.asks.clear();
    w.pump(1200);
    CHECK(app.on("left"));
    CHECK(w.until([&] { return app.get("shown") == "false"; }, 600));
    w.pump(300);
    CHECK(w.ours().empty());
    /* another one by hand: its hide is not this one's */
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    {
        App other;
        w.apps = {&app, &other};
        w.pump(400);
        const unsigned id = seen(w).id;
        app.all.clear();
        other.hide();
        w.pump(500);
        CHECK(app.on("left") && other.on("left"));             /* told the same */
        for (const std::string &s : app.all)                   /* not for a moment: the app would have it back at its next ask */
            EQUAL(field(s, "shown"), std::string("true"));
        EQUAL(seen(w).id, id);
        w.apps = {&app};
    }
    w.pump(300);
    CHECK(app.on("left"));
    /* the app ends */
    app.leave();
    w.pump(400);
    CHECK(w.ours().empty());
    /* nobody there: the program ends too, and comes with the next app */
    const int starts = w.starts;
    CHECK(w.until([&] { return !w.program.running(); }, 2500));
    EQUAL(w.program.code, 0);
    App next;
    w.apps = {&next};
    next.show("left");
    CHECK(w.until([&] { return next.on("left"); }, 5000));
    EQUAL(w.starts, starts + 1);
    /* nonsense is no ask, and too long a line ends only that connection */
    {
        App bad;
        w.apps = {&next, &bad};
        bad.say("{\"op\":\"reboot\"}");
        bad.say("hello");
        w.pump(100);
        CHECK(bad.fd >= 0);
        for (int i = 0; i < 20 && bad.fd >= 0; i++) {
            const std::string junk(1000, 'x');
            if (write(bad.fd, junk.data(), junk.size()) < 0)
                break;
            w.pump(10);
        }
        CHECK(w.until([&] { return bad.fd < 0; }, 1000));
        w.apps = {&next};
    }
    CHECK(next.on("left"));
}

/* The stalk pushed all the way: the signal flashes until it is switched off, and it is one picture from the first second to
 * the last. (STEADY: how many seconds.) */
void steady()
{
    const char *const said = getenv("STEADY");
    const int secs = said ? atoi(said) : 20;
    World w;
    App app;
    w.apps = {&app};
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(500);
    app.all.clear();
    const Layer first = seen(w);
    Layer last = first;
    uint64_t least = ~0ull;
    for (int i = 0; i < secs; i++) {
        w.pump(1000);
        const Layer now = seen(w);
        EQUAL(now.id, first.id);                               /* never taken away and made anew */
        least = std::min(least, now.sent - last.sent);
        last = now;
    }
    CHECK(app.all.size() >= (size_t)secs);
    for (const std::string &s : app.all)                       /* not gone for a moment either */
        CHECK(field(s, "shown") == "true" && field(s, "map") == "shown" && field(s, "camera") == "left");
    note("on for " + std::to_string(secs) + " s: " + std::to_string(last.sent - first.sent) + " pictures, in each second at least " + std::to_string(least));
    CHECK(least >= 15);
}

void video_stops()
{
    World w;
    App app;
    w.apps = {&app};
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(500);
    w.camera.sends = false;
    const int64_t stopped = clock_ms();
    CHECK(w.until([&] { return app.get("shown") == "false"; }, 700));
    note("no video any more -> off the cluster: " + std::to_string(clock_ms() - stopped) + " ms");
    w.pump(60);
    CHECK(w.ours().empty());                                   /* a still picture would be a lie */
    w.camera.sends = true;
    CHECK(w.until([&] { return app.on("left"); }, 1600));
}

void cluster_taken()
{
    World w;
    App app;
    w.apps = {&app};
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(300);
    w.renderer.say("down");                                    /* the cluster's display service goes and comes back */
    w.pump(1500);
    CHECK(app.get("shown") == "false");
    w.renderer.say("up");                                      /* the renderer lets the apps back one by one, 10 s apart */
    CHECK(w.until([&] { return app.on("left"); }, 16000));
    /* the renderer is updated or fails: its service starts anew */
    const int64_t gone = clock_ms();
    kill(w.renderer.pid, SIGKILL);
    CHECK(w.until([&] { return !w.renderer.running(); }, 1000));
    CHECK(w.until([&] { return app.get("shown") == "false"; }, 300));
    EQUAL(app.get("fault"), std::string());
    CHECK(w.until([&] { return app.get("fault") == "renderer"; }, 4000));
    note("the renderer gone -> the app is told: " + std::to_string(clock_ms() - gone) + " ms");
    w.render();
    CHECK(w.until([&] { return app.on("left"); }, 8000));
    EQUAL(app.get("fault"), std::string());
    w.pump(400);
    seen(w);
    CHECK(w.until([&] { return w.waze.map_state == "shown"; }, 3000));
}

void hangs()
{
    World w;
    App app;
    w.apps = {&app};
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(300);
    seen(w);
    const int starts = w.starts;
    close(open("hang", O_WRONLY | O_CREAT, 0600));
    const int64_t from = clock_ms();
    w.starter = false;
    CHECK(w.until([&] { return !w.program.running(); }, 2500));
    EQUAL(w.program.code, 70);
    CHECK(w.ours().empty());
    note("the decoder hangs -> all of it off the cluster: " + std::to_string(clock_ms() - from) + " ms");
    CHECK(rename("hang", "hang.old") == 0);
    w.starter = true;
    App next;
    w.apps = {&next};
    next.show("left");
    CHECK(w.until([&] { return next.on("left"); }, 6000));
    EQUAL(w.starts, starts + 1);
    /* told to stop (an update): at once, and nothing stays */
    kill(w.program.pid, SIGTERM);
    w.starter = false;
    CHECK(w.until([&] { return !w.program.running(); }, 500));
    EQUAL(w.program.code, 0);
    CHECK(w.ours().empty());
}

void slow()
{
    World w;
    App app;
    w.apps = {&app};
    close(open("slow", O_WRONLY | O_CREAT, 0600));             /* a picture takes 60 ms, and there is one every 33 */
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(500);
    const Layer from = seen(w);
    for (int i = 0; i < 20; i++) {
        w.pump(100);
        CHECK(app.on("left"));
    }
    const Layer to = seen(w);
    note("pictures a second when each takes 60 ms: " + std::to_string((to.frames - from.frames) / 2));
    CHECK(to.id == from.id && to.frames - from.frames >= 16);
    /* it still hears what it is told */
    app.hide();
    const int64_t told = clock_ms();
    CHECK(w.until([&] { return app.get("map") == "hidden"; }, 400));
    note("and the app's word is heard within " + std::to_string(clock_ms() - told) + " ms");
    w.pump(300);
    CHECK(w.ours().empty());
    /* it is over: all of them again */
    CHECK(rename("slow", "slow.old") == 0);
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 1500));
    w.pump(2500);
    CHECK(atof(app.get("fps").c_str()) > 24);
}

/* The hardest picture for the line to the cluster: all of it moves, at the camera unit's size. */
void motion()
{
    World w;
    w.camera.units = units_of(g_stream.substr(0, g_stream.rfind('/')) + "/motion.h264");
    App app;
    w.apps = {&app};
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    w.pump(1000);
    const Layer from = seen(w);
    w.pump(3000);
    const Layer to = seen(w);
    note("all of it moving, " + app.get("size") + ", pictures in 3 s: " + became(from, to) + "; " + std::to_string(to.kb - from.kb) + " KB");
    EQUAL(app.get("size"), std::string("1280x480"));
    EQUAL(to.id, from.id);
    CHECK(app.on("left") && to.sent - from.sent >= 45);        /* 15 a second at the least */
    EQUAL(w.waze.card_state, std::string("shown"));
}

/* The navigation's map on the head-up display too: that makes three videos, and the display has room for two. The
 * renderer then draws the two on the map area as one, each time whole and in coarser colours. (In the car the head-up
 * display has a share of the line of its own, so its map goes on beside that; this renderer gives it none.) */
void hud()
{
    World w(true);
    App app;
    w.apps = {&app};
    CHECK(w.until([&] { return w.waze.hud_state == "shown"; }, 5000));
    const auto up = [&] {                                      /* its map there */
        w.layers();
        const std::vector<Layer> l = w.waze.layers("hud");
        CHECK(l.size() == 1 && l[0].state == "shown");
        return l[0];
    };
    const int64_t asked = clock_ms();
    app.show("left");
    CHECK(w.until([&] { return app.on("left"); }, 4000));
    note("asked -> on the cluster: " + std::to_string(clock_ms() - asked) + " ms");
    w.pump(1000);
    seen(w);
    const Layer head = up(), from = w.waze.composed();
    w.pump(3000);
    seen(w);
    const Layer head2 = up(), to = w.waze.composed();
    note("pictures in 3 s: " + became(from, to));
    note("the map on the head-up display: " + became(head, head2));
    CHECK(app.on("left") && to.sent - from.sent >= 45);        /* 15 a second at the least */
    EQUAL(w.waze.card_state, std::string("shown"));
    app.hide();
    CHECK(w.until([&] { return app.get("map") == "hidden"; }, 400));
    w.pump(1500);
    CHECK(w.ours().empty());
    up();
    const Layer map = w.map();
    w.pump(1000);
    CHECK(w.map().sent > map.sent + 5);                        /* the map is back, moving, with a place of its own again */
}

void sample()
{
    World w;
    App hand;
    w.apps = {&hand};
    hand.say("{\"op\":\"sample\",\"secs\":2}");
    CHECK(w.until([&] { return hand.get("sample").find("being written") != std::string::npos; }, 1000));
    CHECK(w.until([&] { return hand.get("sample").find(" pictures, ") != std::string::npos; }, 4000));
    note(hand.get("sample"));
    CHECK(w.ours().empty());                                   /* looked at, not shown */
    /* what is in it is what was sent, tags and all */
    const std::vector<Bytes> got = units_of("samples/stream.h264");
    CHECK(got.size() > 30 && got.size() < 70);
    std::vector<Bytes> sent;
    for (const Bytes &u : w.camera.units) {
        Bytes a;
        for (const Bytes &nal : tagged(u, 3)) {
            a.insert(a.end(), {0, 0, 0, 1});
            a.insert(a.end(), nal.begin(), nal.end());
        }
        sent.push_back(a);
    }
    const size_t at = (size_t)(std::find(sent.begin(), sent.end(), got[0]) - sent.begin());
    CHECK(at < sent.size());
    for (size_t i = 0; i < got.size(); i++)
        CHECK(got[i] == sent[(at + i) % sent.size()]);
    const std::vector<std::string> files = {"samples/stream.h264"};
    CHECK(access(files[0].c_str(), R_OK) == 0);
}

}  // namespace

int main(int argc, char **argv)
{
    if (argc < 5) {
        std::cerr << "program_test <folder> <host_service> <program> <stream.h264> [<test>]\n";
        return 2;
    }
    signal(SIGPIPE, SIG_IGN);
    std::string *const out[] = {&g_renderer, &g_program, &g_stream};
    for (int i = 0; i < 3; i++) {
        char *p = realpath(argv[i + 2], nullptr);
        if (!p) {
            std::cerr << argv[i + 2] << ": " << strerror(errno) << "\n";
            return 2;
        }
        *out[i] = p;
        free(p);
    }
    CHECK(chdir(argv[1]) == 0);
    Tests all = {{"picture", picture}, {"steady", steady}, {"sides", sides}, {"asks", who_asks}, {"stops", video_stops},
                 {"taken", cluster_taken}, {"hangs", hangs}, {"slow", slow}, {"motion", motion}, {"hud", hud}, {"sample", sample}};
    if (argc > 5)
        all.erase(std::remove_if(all.begin(), all.end(), [&](const Tests::value_type &t) { return t.first != argv[5]; }), all.end());
    return run(all);
}
