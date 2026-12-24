// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "screen.h"

#include <algorithm>

#include "log.h"

namespace sidecam {

namespace {
const char *const kTarget = "map";
}

ClusterScreen::ClusterScreen(const std::string &socket) : client_("turncamera-video", socket)
{
    now_ = there_ms_ = clock_ms();
    client_.on_layer = [this](uint32_t ref, const std::string &state, const std::string &reason) {
        if (!ref || ref != picture_)
            return;
        if (state != state_ || reason != reason_)
            log_info("cluster: picture %s%s%s", state.c_str(), reason.empty() ? "" : " - ", reason.c_str());
        state_ = state;
        reason_ = reason;
    };
    client_.on_error = [this](const std::string &op, uint32_t ref, const std::string &reason) {
        if (!ref || (ref != picture_ && ref != ground_))
            return;
        log_warn("cluster: %s of the %s refused: %s", op.c_str(), ref == ground_ ? "ground" : "picture", reason.c_str());
        if (ref == ground_) {          /* the picture is worth more than a clean edge */
            client_.drop(ground_);
            ground_ = 0;
            return;
        }
        refused_ = reason;
        refused_ms_ = now_;
        drop();
    };
    client_.on_quarantine = [](const std::string &reason) {
        if (!reason.empty())
            log_warn("cluster: kept off the display until the next drive: %s", reason.c_str());
    };
}

void ClusterScreen::make(const Box &box)
{
    box_ = box;
    made_ms_ = step_ms_ = now_;
    state_.clear();
    reason_.clear();
    seen_ = 0;
    leaving_ = false;

    ground_at_ = cr::LayerOptions();       /* the whole target */
    ground_at_.target = kTarget;
    ground_at_.visible = false;
    ground_at_.opacity = 0;
    cr::ImageOptions black;
    black.w = black.h = 4;
    ground_ = client_.image(ground_at_, black);
    uint8_t px[4 * 4 * 4] = {0};
    for (size_t i = 3; i < sizeof px; i += 4)
        px[i] = 255;
    client_.pixels(ground_, {}, px, sizeof px);

    picture_at_ = cr::LayerOptions();
    picture_at_.target = kTarget;
    picture_at_.x = box.x;
    picture_at_.y = box.y;
    picture_at_.w = box.w;
    picture_at_.h = box.h;
    picture_at_.contend = true;            /* also where BMW's own map is */
    picture_at_.opacity = 0;
    cr::VideoOptions v;
    v.w = box.w;
    v.h = box.h;
    /* What differs little is sent soon, not after a second: at night that can be a car. */
    v.level_bits = 1;
    v.dirty_threshold = 4;
    v.settle_ms = 250;
    v.stall_ms = 1000;                     /* the least it takes: should this program hang */
    if (client_.takes_fresh_ms())
        v.fresh_ms = 300;
    picture_ = client_.video(picture_at_, v);
}

void ClusterScreen::drop()
{
    /* the ground first: never without the picture */
    if (ground_)
        client_.drop(ground_);
    if (picture_)
        client_.drop(picture_);
    ground_ = picture_ = 0;
    state_.clear();
    reason_.clear();
    seen_ = 0;
    leaving_ = false;
}

void ClusterScreen::show(const Box &box, std::vector<uint8_t> *atlas)
{
    if (!client_.connected())
        return;                            /* the next picture is 33 ms away */
    if (!refused_.empty()) {
        if (now_ - refused_ms_ < kRefusedMs)
            return;
        refused_.clear();
    }
    if (picture_ && (leaving_ || !(box == box_)))
        drop();
    if (!picture_)
        make(box);
    client_.frame(picture_, atlas, ++id_);
}

void ClusterScreen::hide(bool soft)
{
    if (!picture_)
        return;
    if (soft && state_ == "shown" && seen_ > 0)
        leaving_ = true;
    else
        drop();
}

void ClusterScreen::apply()
{
    const float o = seen_ * seen_ * (3 - 2 * seen_);
    if (ground_) {
        ground_at_.visible = o > 0;
        ground_at_.opacity = o;
        client_.set(ground_, ground_at_);
    }
    picture_at_.opacity = o;
    client_.set(picture_, picture_at_);
}

void ClusterScreen::fade()
{
    if (now_ - step_ms_ < kStepMs)
        return;
    const float passed = (float)std::min<int64_t>(now_ - step_ms_, 3 * kStepMs);
    step_ms_ = now_;
    float to = 0;                          /* not on the cluster: it comes in anew when it is */
    if (state_ == "shown")
        to = leaving_ ? std::max(0.0f, seen_ - passed / kOutMs) : std::min(1.0f, seen_ + passed / kInMs);
    if (leaving_ && to <= 0) {
        drop();
        return;
    }
    if (to == seen_)
        return;
    seen_ = to;
    apply();
}

void ClusterScreen::poll(int64_t now_ms)
{
    now_ = now_ms;
    client_.poll(now_ms);
    if (client_.connected() != there_) {
        there_ = !there_;
        there_ms_ = now_ms;
        log_info("cluster: renderer %s", there_ ? "there" : "gone");
    }
    /* It would make the layers again by itself, empty: the next picture does. */
    if (!there_ && picture_)
        drop();
    if (picture_)
        fade();
}

int ClusterScreen::wait_ms() const
{
    return picture_ && state_ == "shown" && (leaving_ || seen_ < 1) ? (int)kStepMs : 100;
}

const char *ClusterScreen::map() const
{
    if (!picture_ || leaving_)
        return "hidden";
    if (state_ == "shown")
        return "shown";
    return now_ - made_ms_ > kBlockedMs && state_ == "waiting" ? "blocked" : "waiting";
}

const char *ClusterScreen::fault(std::string *why) const
{
    why->clear();
    if (!client_.quarantine.empty()) {
        *why = client_.quarantine;
        return "held";
    }
    if (!there_ && now_ - there_ms_ > kAwayMs) {
        *why = "the cluster renderer is not there";
        return "renderer";
    }
    if (!refused_.empty()) {
        *why = refused_;
        return "refused";
    }
    return "";
}

}  // namespace sidecam
