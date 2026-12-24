// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "port.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include "log.h"

namespace sidecam {

namespace {
void set_up(int fd)
{
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    fcntl(fd, F_SETFD, FD_CLOEXEC);
}
}  // namespace

int listen_at(const std::string &path, std::string *err)
{
    struct sockaddr_un at;
    memset(&at, 0, sizeof at);
    at.sun_family = AF_UNIX;
    if (path.empty() || path.size() >= sizeof at.sun_path) {
        *err = "no path for a socket: " + path;
        return -1;
    }
    memcpy(at.sun_path, path.c_str(), path.size());
    struct stat st;
    if (lstat(path.c_str(), &st) == 0 && S_ISSOCK(st.st_mode))
        unlink(path.c_str());
    const int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0 || bind(fd, (struct sockaddr *)&at, sizeof at) != 0 || listen(fd, 4) != 0) {
        *err = path + ": " + strerror(errno);
        if (fd >= 0)
            close(fd);
        return -1;
    }
    return fd;
}

int listen_from_systemd()
{
    const char *pid = getenv("LISTEN_PID"), *fds = getenv("LISTEN_FDS");
    if (!pid || !fds || atol(pid) != (long)getpid() || atoi(fds) < 1)
        return -1;
    return 3;                                      /* the first one it passes */
}

AppPort::AppPort(int listen_fd) : listen_(listen_fd) { set_up(listen_); }

AppPort::~AppPort()
{
    for (auto &a : apps_)
        close(a.second.fd);
    close(listen_);
}

void AppPort::wait_for(std::vector<struct pollfd> *fds) const
{
    fds->push_back({listen_, POLLIN, 0});
    for (const auto &a : apps_)
        fds->push_back({a.second.fd, (short)(a.second.out.empty() ? POLLIN : POLLIN | POLLOUT), 0});
}

void AppPort::gone(int app)
{
    const auto it = apps_.find(app);
    if (it == apps_.end())
        return;
    close(it->second.fd);
    apps_.erase(it);
    log_info("app %d: gone", app);
    if (on_gone)
        on_gone(app);
}

void AppPort::take()
{
    for (;;) {
        const int fd = accept(listen_, nullptr, nullptr);
        if (fd < 0)
            return;
        if (apps_.size() >= kApps) {
            close(fd);
            continue;
        }
        set_up(fd);
        App a;
        a.fd = fd;
        apps_[++last_] = a;
        log_info("app %d: there", last_);
    }
}

bool AppPort::read_from(int app, App *a)
{
    char b[4096];
    for (int turn = 0; turn < 8; turn++) {         /* then the others' turn */
        const ssize_t n = read(a->fd, b, sizeof b);
        if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR))
            return false;
        if (n < 0)
            return true;
        a->in.append(b, (size_t)n);
        size_t from = 0, end;
        while ((end = a->in.find('\n', from)) != std::string::npos) {
            const std::string line = a->in.substr(from, end - from);
            from = end + 1;
            std::string err;
            const Ask ask = parse_ask(line, &err);
            if (ask.op == Ask::None)
                log_warn("app %d: %s", app, err.c_str());
            else if (on_ask)
                on_ask(app, ask);
        }
        a->in.erase(0, from);
        if (a->in.size() > kMaxLine) {
            log_warn("app %d: a line without an end", app);
            return false;
        }
    }
    return true;
}

bool AppPort::write_to(App *a)
{
    while (!a->out.empty()) {
        const ssize_t n = write(a->fd, a->out.data(), a->out.size());
        if (n < 0)
            return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
        a->out.erase(0, (size_t)n);
    }
    return true;
}

void AppPort::serve(const std::vector<struct pollfd> &fds)
{
    std::vector<int> over;
    for (auto &a : apps_) {
        short said = 0;
        for (const struct pollfd &p : fds)
            if (p.fd == a.second.fd)
                said = p.revents;
        if ((said & (POLLIN | POLLHUP | POLLERR) && !read_from(a.first, &a.second)) || (said & POLLOUT && !write_to(&a.second)))
            over.push_back(a.first);
    }
    for (const int app : over)
        gone(app);
    for (const struct pollfd &p : fds)
        if (p.fd == listen_ && p.revents)
            take();
}

void AppPort::tell(const std::string &line)
{
    std::vector<int> over;
    for (auto &a : apps_) {
        if (a.second.out.size() + line.size() > kOut)
            continue;
        a.second.out += line + "\n";
        if (!write_to(&a.second))
            over.push_back(a.first);
    }
    for (const int app : over)
        gone(app);
}

}  // namespace sidecam
