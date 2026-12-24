// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The instrument cluster as the Screen sidecam.h asks for: two layers on the
 * cluster renderer's `map` target (vendor/cluster-render/, the service's own
 * client).
 *
 *   the ground   black, over the whole map, so that nothing of the map is left
 *                around the picture; the renderer also stops sending the map
 *                under it, and the picture has that bandwidth
 *   the picture  over it, in its box
 *
 * Both are made with the first picture of each showing and dropped after its
 * last: what a layer had before is never on the cluster again, and as the
 * newest ones of their order (class content, z 0, as Waze's map) they lie over
 * the map and under its turn card (z 1). The ground follows the picture: seen
 * only while the renderer says the picture is, so nothing can leave the map
 * black. They fade in and out together.
 *
 * Every method from one thread. */
#ifndef SIDECAM_CAR_SCREEN_H
#define SIDECAM_CAR_SCREEN_H

#include <stdint.h>
#include <string>
#include <vector>

#include "cluster_render/client.h"
#include "sidecam.h"

namespace sidecam {

class ClusterScreen : public Screen {
public:
    static const int64_t kInMs = 180, kOutMs = 150;     /* a fade */
    static const int64_t kStepMs = 16;
    static const int64_t kBlockedMs = 1500;             /* not on the cluster by then: something is in the way */
    static const int64_t kAwayMs = 3000;                /* the renderer gone this long is a fault */
    static const int64_t kRefusedMs = 3000;             /* the next try after a refusal */

    explicit ClusterScreen(const std::string &socket);

    void show(const Box &box, std::vector<uint8_t> *atlas) override;
    void hide(bool soft) override;

    /* At least every 100 ms, and after wait_ms(). */
    void poll(int64_t now_ms);
    int fd() const { return client_.fd(); }
    bool wants_write() const { return client_.wants_write(); }     /* the last picture is not all sent yet */
    int wait_ms() const;

    /* Layers of ours are there, seen or not. */
    bool busy() const { return picture_ != 0; }
    /* "hidden": no picture; "shown"; "waiting": not yet; "blocked": the
     * cluster does not show its map area (another view is chosen there). */
    const char *map() const;
    /* "", or what is wrong: "renderer" (not there), "held" (it keeps this
     * program off the display until the next drive), "refused"; *why: in the
     * renderer's words. */
    const char *fault(std::string *why) const;

private:
    void make(const Box &box);
    void drop();
    void fade();
    void apply();

    cr::Client client_;
    cr::LayerOptions ground_at_, picture_at_;
    uint32_t ground_ = 0, picture_ = 0;
    Box box_;
    uint64_t id_ = 0;
    std::string state_, reason_;        /* the picture's, as the renderer says */
    float seen_ = 0;                    /* 0-1, how far the fade is */
    bool leaving_ = false;
    bool there_ = false;
    std::string refused_;
    int64_t now_ = 0, made_ms_ = 0, step_ms_ = 0, there_ms_ = 0, refused_ms_ = 0;
};

}  // namespace sidecam

#endif
