// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The socket the app asks on (car/port.h), with apps that do everything wrong.
 *
 *   port_test <folder for the socket> */
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#include "check.h"
#include "port.h"

using namespace sidecam;

namespace {

std::string g_dir;

int listening()
{
    std::string err;
    const int fd = listen_at(g_dir + "/port.sock", &err);
    if (fd < 0)
        throw Failed(err);
    return fd;
}

struct Rig {
    AppPort port{listening()};
    std::vector<std::string> heard;                 /* "<app>: <op>" */
    std::vector<int> left;

    Rig()
    {
        port.on_ask = [this](int app, const Ask &a) {
            heard.push_back(std::to_string(app) + (a.op == Ask::Hello ? ": hello" : a.op == Ask::Hide ? ": hide" : ": else"));
        };
        port.on_gone = [this](int app) { left.push_back(app); };
    }
    /* Until nothing more comes. */
    void serve()
    {
        for (int quiet = 0; quiet < 2;) {
            std::vector<struct pollfd> fds;
            port.wait_for(&fds);
            quiet = poll(fds.data(), (nfds_t)fds.size(), 5) > 0 ? 0 : quiet + 1;
            port.serve(fds);
        }
    }
};

struct App {
    int fd = -1;
    App()
    {
        struct sockaddr_un at;
        memset(&at, 0, sizeof at);
        at.sun_family = AF_UNIX;
        strcpy(at.sun_path, (g_dir + "/port.sock").c_str());
        fd = socket(AF_UNIX, SOCK_STREAM, 0);
        CHECK(connect(fd, (struct sockaddr *)&at, sizeof at) == 0);
        fcntl(fd, F_SETFL, O_NONBLOCK);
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
    void say(const std::string &s) { CHECK(write(fd, s.data(), s.size()) == (ssize_t)s.size()); }
    /* What there is to read now; *over: the other end closed. */
    std::string hear(bool *over = nullptr)
    {
        std::string s;
        char b[4096];
        ssize_t n;
        while ((n = read(fd, b, sizeof b)) > 0)
            s.append(b, (size_t)n);
        if (over)
            *over = n == 0 || (n < 0 && errno != EAGAIN);
        return s;
    }
};

void lines()
{
    Rig r;
    App a, b;
    a.say("{\"op\":\"hel");                          /* in pieces, and two at once */
    r.serve();
    CHECK(r.heard.empty());
    a.say("lo\",\"v\":1,\"app\":\"x\"}\n{\"op\":\"hide\"}\n");
    b.say("what\n{\"op\":\"reboot\"}\n\n{\"op\":\"hide\"}\n");   /* nonsense is no ask, and the next one counts */
    r.serve();
    EQUAL(r.heard.size(), (size_t)3);
    EQUAL(r.heard[0], std::string("1: hello"));
    EQUAL(r.heard[1], std::string("1: hide"));
    EQUAL(r.heard[2], std::string("2: hide"));
    r.port.tell("{\"v\":1}");
    EQUAL(a.hear(), std::string("{\"v\":1}\n"));
    EQUAL(b.hear(), std::string("{\"v\":1}\n"));
    a.leave();
    r.serve();
    EQUAL(r.left.size(), (size_t)1);
    EQUAL(r.left[0], 1);
    r.port.tell("{\"v\":2}");
    EQUAL(b.hear(), std::string("{\"v\":2}\n"));
}

void how_many()
{
    Rig r;
    App a[AppPort::kApps];
    r.serve();
    EQUAL(r.port.apps(), (size_t)AppPort::kApps);
    bool over = false;
    {
        App more;
        r.serve();
        more.hear(&over);
        CHECK(over);                                /* told at once, not left waiting */
    }
    EQUAL(r.port.apps(), (size_t)AppPort::kApps);
    a[1].leave();
    App next;
    r.serve();
    EQUAL(r.port.apps(), (size_t)AppPort::kApps);
    next.say("{\"op\":\"hide\"}\n");
    r.serve();
    EQUAL(r.heard.size(), (size_t)1);
    next.hear(&over);
    CHECK(!over);
}

void no_end()
{
    Rig r;
    App a, b;
    r.serve();
    for (size_t i = 0; i <= kMaxLine / 1000 + 1 && r.left.empty(); i++) {
        a.say(std::string(1000, 'x'));
        r.serve();
    }
    EQUAL(r.left.size(), (size_t)1);
    EQUAL(r.left[0], 1);
    bool over = false;
    b.hear(&over);
    CHECK(!over);
}

/* An app that stopped reading gets no pile of old states when it reads again. */
void does_not_read()
{
    Rig r;
    App a, b;
    r.serve();
    const auto state = [](int i) { return "{\"state\":" + std::to_string(i) + std::string(500, ' ') + "}"; };
    const int many = 4000;                          /* 2 MB */
    size_t got = 0;
    for (int i = 0; i < many; i++) {
        r.port.tell(state(i));
        got += b.hear().size();                     /* the other one misses nothing */
    }
    EQUAL(r.port.apps(), (size_t)2);
    size_t all = 0;
    for (int i = 0; i < many; i++)
        all += state(i).size() + 1;
    EQUAL(got, all);
    std::string in = a.hear();                      /* what its socket took */
    const size_t took = in.size();
    for (std::string more; r.serve(), !(more = a.hear()).empty();)
        in += more;
    CHECK(in.size() > took);                        /* and what was kept for it */
    CHECK(in.size() - took <= (size_t)AppPort::kOut + 600);
    int last = -1;
    for (size_t from = 0, end; from < in.size(); from = end + 1) {       /* whole lines, in order */
        end = in.find('\n', from);
        CHECK(end != std::string::npos);
        const int i = atoi(in.c_str() + from + 9);
        CHECK(i > last);
        EQUAL(in.substr(from, end - from), state(i));
        last = i;
    }
    CHECK(last < many - 1);
    r.port.tell("{\"v\":1}");                       /* from now on it has them again */
    EQUAL(a.hear(), std::string("{\"v\":1}\n"));
}

}  // namespace

int main(int argc, char **argv)
{
    g_dir = argc > 1 ? argv[1] : ".";
    return run({{"lines, whole and in pieces", lines}, {"no more than four apps", how_many}, {"a line without an end", no_end},
                {"an app that does not read", does_not_read}});
}
