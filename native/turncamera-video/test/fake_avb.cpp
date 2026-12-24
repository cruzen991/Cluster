// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* A stand-in for the head unit's media bus library: the stream is what comes
 * as datagrams on the unix socket FAKE_AVB names, each handed over on a
 * thread of its own, as the bus's are. Without FAKE_AVB there is no bus. */
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <atomic>
#include <string>
#include <thread>
#include <vector>

extern "C" {
struct IasAvbPacket {
    uint32_t size;
    void *data;
};
typedef void (*IasAvbH264Cb)(void *handle, const IasAvbPacket *pkt, void *user);
void *ias_avbbridge_create_receiver(const char *receiver, const char *stream);
int ias_avbbridge_register_H264_cb(void *handle, IasAvbH264Cb cb, void *user);
void ias_avbbridge_destroy_receiver(void *handle);
}

namespace {
struct Receiver {
    int fd = -1;
    std::string path;
    std::atomic<bool> end{false};
    std::thread thread;
};
}  // namespace

void *ias_avbbridge_create_receiver(const char *receiver, const char *stream)
{
    const char *path = getenv("FAKE_AVB");
    if (!path)
        return nullptr;
    Receiver *r = new Receiver;
    r->path = path;
    struct sockaddr_un at;
    memset(&at, 0, sizeof at);
    at.sun_family = AF_UNIX;
    snprintf(at.sun_path, sizeof at.sun_path, "%s", path);
    unlink(path);
    r->fd = socket(AF_UNIX, SOCK_DGRAM, 0);
    const int room = 1 << 20;
    setsockopt(r->fd, SOL_SOCKET, SO_RCVBUF, &room, sizeof room);
    if (r->fd < 0 || bind(r->fd, (struct sockaddr *)&at, sizeof at) != 0) {
        fprintf(stderr, "fake bus: %s: %s\n", path, strerror(errno));
        delete r;
        return nullptr;
    }
    fprintf(stderr, "fake bus: %s joins %s\n", receiver, stream);
    return r;
}

int ias_avbbridge_register_H264_cb(void *handle, IasAvbH264Cb cb, void *user)
{
    Receiver *r = static_cast<Receiver *>(handle);
    r->thread = std::thread([r, cb, user] {
        std::vector<uint8_t> b(65536);
        while (!r->end) {
            struct pollfd p = {r->fd, POLLIN, 0};
            if (poll(&p, 1, 50) <= 0)
                continue;
            const ssize_t n = recv(r->fd, b.data(), b.size(), 0);
            if (n <= 0)
                continue;
            IasAvbPacket pkt = {(uint32_t)n, b.data()};
            cb(r, &pkt, user);
        }
    });
    return 0;
}

void ias_avbbridge_destroy_receiver(void *handle)
{
    Receiver *r = static_cast<Receiver *>(handle);
    r->end = true;
    if (r->thread.joinable())
        r->thread.join();
    close(r->fd);
    unlink(r->path.c_str());
    delete r;
}
