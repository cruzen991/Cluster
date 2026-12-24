// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "program.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <atomic>
#include <string>
#include <thread>

#include "ask.h"
#include "log.h"
#include "port.h"
#include "screen.h"
#include "stream.h"

#ifndef SIDECAM_VERSION
#define SIDECAM_VERSION "0"
#endif
#ifndef SIDECAM_SOURCE
#define SIDECAM_SOURCE "-"
#endif

namespace sidecam {

namespace {

const char *const kSocket = "/dev/shm/turncamera-video/sidecam.sock";

struct Options {
    std::string socket;                                    /* empty: the one systemd opened */
    std::string render = cr::kDefaultSocket;
    std::string stream = "media_transport.avb_streaming.1";      /* the camera unit's */
    std::string samples = "/run/turncamera-video";
    int64_t idle_ms = 60000;                               /* no app for this long: the end */
};

/* ---- the watch over the thread that does the work ---- */

/* The renderer takes the picture down by itself when no new one comes, but
 * the black ground under it only with its connection. So a hang with a
 * picture on the cluster ends that, and the program; systemd starts it
 * again. Plain numbers at file scope: the thread may outlive main(). */
const int64_t kHungMs = 1200, kStuckMs = 20000;
std::atomic<int64_t> g_beat{0};
std::atomic<bool> g_showing{false};
std::atomic<int> g_render{-1};

void watch()
{
    for (;;) {
        poll(nullptr, 0, 200);
        const int64_t since = clock_ms() - g_beat.load();
        if (since < (g_showing.load() ? kHungMs : kStuckMs))
            continue;
        const int fd = g_render.load();
        if (fd >= 0)
            shutdown(fd, SHUT_RDWR);           /* even where the process cannot end: stuck in a driver */
        log_error("hung for %lld ms: the end", (long long)since);
        _exit(70);
    }
}

/* ---- signals ---- */

int g_stop[2] = {-1, -1};
void on_signal(int)
{
    const char c = 1;
    const ssize_t done = write(g_stop[1], &c, 1);
    (void)done;
}

/* ---- a piece of the stream in a file, asked by hand ---- */

class Sample {
public:
    static const size_t kMost = 32u << 20;
    ~Sample() { end(); }
    void start(const std::string &dir, int secs, int64_t now)
    {
        end();
        path_ = dir + "/stream.h264";
        bytes_ = units_ = 0;
        const int fd = open(path_.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0640);
        f_ = fd < 0 ? nullptr : fdopen(fd, "wb");
        until_ = now + secs * 1000;
        if (!f_) {
            said_ = path_ + ": " + strerror(errno);
            log_warn("sample: %s", said_.c_str());
            return;
        }
        log_info("sample: %d s into %s", secs, path_.c_str());
    }
    void unit(const uint8_t *au, size_t size)
    {
        if (!f_)
            return;
        if (bytes_ + size > kMost || fwrite(au, 1, size, f_) != size) {
            end();
            return;
        }
        bytes_ += size;
        units_++;
    }
    void tick(int64_t now)
    {
        if (f_ && now >= until_)
            end();
    }
    std::string text() const { return f_ ? "being written: " + path_ : said_; }

private:
    void end()
    {
        if (!f_)
            return;
        fclose(f_);
        f_ = nullptr;
        said_ = path_ + ": " + std::to_string(units_) + " pictures, " + std::to_string(bytes_) + " bytes";
        log_info("sample: %s", said_.c_str());
    }
    FILE *f_ = nullptr;
    std::string path_, said_;
    size_t bytes_ = 0, units_ = 0;
    int64_t until_ = 0;
};

/* ---- the work ---- */

class Program {
public:
    Program(VideoDecoder &decoder, const Options &o, int listen_fd);
    int run();

private:
    static const int64_t kTurnMs = 30;             /* of taking the stream in, at a time */
    static const int64_t kJoinMs = 5000;           /* the stream not joined: again this often */
    static const int64_t kSilentMs = 15000;        /* asked all this time and not one packet: joined anew */
    static const int64_t kDecoderMs = 60000;       /* nothing asked this long: the decoder closed */

    void ask(int app, const Ask &a);
    void join(int64_t now);
    void tell(int64_t now);
    const char *fault(std::string *why) const;

    VideoDecoder &decoder_;
    const Options o_;
    ClusterScreen screen_;
    Sidecam cam_;
    CarStream stream_;
    AppPort port_;
    Sample sample_;

    int owner_ = 0;                                /* the app whose picture it is */
    bool news_ = true;                             /* an app came or asked: it is told at once */
    int64_t app_ms_, asked_ms_, join_ms_ = 0, packet_ms_ = 0, silent_ms_ = 0;
    std::string no_stream_;
    std::string told_;
    int64_t told_ms_ = 0, fps_ms_ = 0;
    uint64_t fps_shown_ = 0;
    double fps_ = 0;
};

Program::Program(VideoDecoder &decoder, const Options &o, int listen_fd)
    : decoder_(decoder), o_(o), screen_(o.render), cam_(decoder, screen_), port_(listen_fd)
{
    app_ms_ = asked_ms_ = clock_ms();
    port_.on_ask = [this](int app, const Ask &a) { ask(app, a); };
    port_.on_gone = [this](int app) {
        if (app != owner_)
            return;
        owner_ = 0;
        cam_.hide();
    };
    cam_.on_unit = [this](const uint8_t *au, size_t size) { sample_.unit(au, size); };
}

void Program::ask(int app, const Ask &a)
{
    const int64_t now = clock_ms();
    news_ = news_ || a.op != Ask::Show;            /* renewed twice a second: no news */
    switch (a.op) {
    case Ask::Show:
        if (app != owner_ || !cam_.asked())
            log_info("app %d: asks", app);
        owner_ = app;
        cam_.show(a.show, now);
        break;
    case Ask::Hide:
        if (app == owner_) {
            cam_.hide();
            owner_ = 0;
        }
        break;
    case Ask::Sample:
        sample_.start(o_.samples, a.secs, now);
        break;
    default:
        break;
    }
}

void Program::join(int64_t now)
{
    if (stream_.joined()) {
        /* Asked all the time and the camera unit quiet: perhaps the bus was started anew under this receiver. */
        if (!cam_.asked() || now - packet_ms_ < kSilentMs)
            silent_ms_ = now;
        if (now - silent_ms_ < kSilentMs)
            return;
        log_warn("stream: not a packet in %lld s: joined anew", (long long)kSilentMs / 1000);
        stream_.leave();
    } else if (!port_.apps() || (join_ms_ && now - join_ms_ < kJoinMs)) {
        return;
    }
    join_ms_ = silent_ms_ = now;
    std::string err;
    if (stream_.join(o_.stream, &err)) {
        no_stream_.clear();
        return;
    }
    if (err != no_stream_)
        log_error("stream: %s", err.c_str());
    no_stream_ = err;
}

const char *Program::fault(std::string *why) const
{
    const char *f = screen_.fault(why);
    if (*f)
        return f;
    if (!no_stream_.empty()) {
        *why = no_stream_;
        return "stream";
    }
    if (cam_.asked() && !cam_.stats().error.empty()) {
        *why = cam_.stats().error;
        return "decoder";
    }
    return "";
}

void Program::tell(int64_t now)
{
    if (now - fps_ms_ >= 1000) {
        fps_ = (double)(cam_.stats().shown - fps_shown_) * 1000.0 / (double)(now - fps_ms_);
        fps_shown_ = cam_.stats().shown;
        fps_ms_ = now;
    }
    if (!port_.apps())
        return;
    Report r;
    r.version = SIDECAM_VERSION;
    r.decoder = decoder_.name();
    r.map = screen_.map();
    r.shown = cam_.showing() && r.map == "shown";
    r.fps = fps_;
    r.fault = fault(&r.why);
    r.sample = sample_.text();
    const std::string key = r.map + (r.shown ? "+" : "-") + r.fault + "/" + name_of(cam_.stats().tag.camera);
    if (!news_ && key == told_ && now - told_ms_ < (cam_.asked() ? 500 : 2000))
        return;
    news_ = false;
    told_ = key;
    told_ms_ = now;
    port_.tell(state_line(cam_.stats(), r));
}

int Program::run()
{
    log_info("turncamera-video %s (%s)", SIDECAM_VERSION, SIDECAM_SOURCE);
    bool decoder_used = false;
    for (;;) {
        std::vector<struct pollfd> fds;
        fds.push_back({g_stop[0], POLLIN, 0});
        fds.push_back({stream_.fd(), POLLIN, 0});
        fds.push_back({screen_.fd(), (short)(screen_.wants_write() ? POLLIN | POLLOUT : POLLIN), 0});
        port_.wait_for(&fds);
        poll(fds.data(), (nfds_t)fds.size(), stream_.left() ? 0 : screen_.wait_ms());

        int64_t now = clock_ms();
        g_beat = now;
        if (fds[0].revents) {
            log_info("told to stop");
            break;
        }
        /* What is waiting first: with a newer picture in it the shown one is not too old. But a picture, or a
         * while of decoding, and the cluster has its turn: where the pictures come faster than they can be made
         * ready, there would be no end to them, and none would ever be sent. */
        stream_.take([&](const uint8_t *p, size_t n, int64_t waited) {
            const int64_t t = clock_ms();
            const uint64_t had = cam_.stats().shown;
            g_beat = packet_ms_ = t;
            cam_.datagram(p, n, t - waited, t, screen_.wants_write());
            return cam_.stats().shown == had && clock_ms() - now < kTurnMs;
        });
        port_.serve(fds);
        now = clock_ms();
        cam_.tick(now);
        screen_.poll(now);
        g_render = screen_.fd();
        g_showing = screen_.busy();

        join(now);
        g_beat = now = clock_ms();
        sample_.tick(now);
        tell(now);
        if (cam_.asked()) {
            asked_ms_ = now;
            decoder_used = true;
        } else if (decoder_used && now - asked_ms_ > kDecoderMs) {
            decoder_.close();
            decoder_used = false;
        }
        if (port_.apps())
            app_ms_ = now;
        else if (now - app_ms_ > o_.idle_ms && !screen_.busy()) {
            log_info("no app: the end");
            break;
        }
    }
    cam_.hide();
    screen_.hide(false);
    g_showing = false;
    stream_.leave();
    return 0;
}

/* ---- one ask by hand ---- */

int ask_by_hand(const std::string &path, const std::string &line, int secs)
{
    struct sockaddr_un at;
    memset(&at, 0, sizeof at);
    at.sun_family = AF_UNIX;
    snprintf(at.sun_path, sizeof at.sun_path, "%s", path.c_str());
    const int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0 || connect(fd, (struct sockaddr *)&at, sizeof at) != 0) {
        fprintf(stderr, "%s: %s\n", path.c_str(), strerror(errno));
        return 1;
    }
    const std::string out = line + "\n";
    if (write(fd, out.data(), out.size()) != (ssize_t)out.size())
        return 1;
    const int64_t until = clock_ms() + secs * 1000;
    for (int64_t now; (now = clock_ms()) < until;) {
        struct pollfd p = {fd, POLLIN, 0};
        if (poll(&p, 1, (int)(until - now)) <= 0)
            continue;
        char b[4096];
        const ssize_t n = read(fd, b, sizeof b);
        if (n <= 0)
            break;
        fwrite(b, 1, (size_t)n, stdout);
        fflush(stdout);
    }
    close(fd);
    return 0;
}

int usage()
{
    fprintf(stderr, "turncamera-video [--socket <path>] [--render <path>] [--stream <name>] [--samples <folder>] [--idle <ms>]\n"
                    "turncamera-video [--socket <path>] ask '<line>' [<seconds>]\n"
                    "turncamera-video --version\n");
    return 2;
}

}  // namespace

int run_program(VideoDecoder &decoder, int argc, char **argv)
{
    Options o;
    for (int i = 1; i < argc; i++) {
        const std::string a = argv[i];
        if (a == "--version") {
            printf("turncamera-video %s\nsource %s\n", SIDECAM_VERSION, SIDECAM_SOURCE);
            return 0;
        }
        if (i + 1 >= argc)
            return usage();
        if (a == "ask")
            return ask_by_hand(o.socket.empty() ? kSocket : o.socket, argv[i + 1], i + 2 < argc ? atoi(argv[i + 2]) : 3);
        const std::string v = argv[++i];
        if (a == "--socket") o.socket = v;
        else if (a == "--render") o.render = v;
        else if (a == "--stream") o.stream = v;
        else if (a == "--samples") o.samples = v;
        else if (a == "--idle") o.idle_ms = atoll(v.c_str());
        else return usage();
    }

    int at = o.socket.empty() ? listen_from_systemd() : -1;
    if (at < 0) {
        std::string err = "no socket: started by its socket unit, or with --socket <path>";
        if (o.socket.empty() || (at = listen_at(o.socket, &err)) < 0) {
            log_error("%s", err.c_str());
            return 1;
        }
    }
    if (pipe(g_stop) != 0)
        return 1;
    for (const int fd : g_stop) {
        fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
        fcntl(fd, F_SETFD, FD_CLOEXEC);
    }
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_signal;
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGINT, &sa, nullptr);
    sa.sa_handler = SIG_IGN;
    sigaction(SIGPIPE, &sa, nullptr);

    g_beat = clock_ms();
    std::thread(watch).detach();
    return Program(decoder, o, at).run();
}

}  // namespace sidecam
