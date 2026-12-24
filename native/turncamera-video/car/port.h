// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The socket the app asks on (ask.h has the lines). Nothing here waits: an
 * app that does not read misses states, one that sends nonsense is told
 * nothing, and one that sends a line without an end is closed. */
#ifndef SIDECAM_CAR_PORT_H
#define SIDECAM_CAR_PORT_H

#include <poll.h>
#include <stddef.h>
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "ask.h"

namespace sidecam {

/* A listening unix socket at path, in place of one left there; -1 with *err. */
int listen_at(const std::string &path, std::string *err);
/* The one systemd opened for this program (its socket unit); -1: none. */
int listen_from_systemd();

class AppPort {
public:
    static const size_t kApps = 4;
    static const size_t kOut = 32u << 10;          /* unread by an app; past it, it misses states */

    explicit AppPort(int listen_fd);
    ~AppPort();
    AppPort(const AppPort &) = delete;
    AppPort &operator=(const AppPort &) = delete;

    /* app: a number of its own for each connection, from 1. */
    std::function<void(int app, const Ask &ask)> on_ask;
    std::function<void(int app)> on_gone;

    size_t apps() const { return apps_.size(); }
    void wait_for(std::vector<struct pollfd> *fds) const;
    /* After poll(): what it said of the same descriptors. */
    void serve(const std::vector<struct pollfd> &fds);
    /* A line to every app, without its newline. */
    void tell(const std::string &line);

private:
    struct App {
        int fd = -1;
        std::string in, out;
    };
    void take();
    bool read_from(int app, App *a);               /* false: it is gone */
    static bool write_to(App *a);
    void gone(int app);

    int listen_;
    int last_ = 0;
    std::map<int, App> apps_;
};

}  // namespace sidecam

#endif
