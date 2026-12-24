// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* Which camera a picture of the camera unit's stream comes from.
 *
 * The unit (ICAM) writes it into the H.264 stream itself: every access unit
 * carries an SEI message "user data unregistered" (NAL type 6, payload type
 * 5) with a UUID of its own and four bytes after it:
 *
 *   uuid  b62c6663 3562426c fb625ef1 45d34153
 *   [16]  not known
 *   [17]  the application the unit runs: 50 (standby) or 51 (active) while it
 *         gives single cameras
 *   [18]  not known (perhaps the mode)
 *   [19]  the picture: 1, 5 front  2, 6 rear  3, 7 left side  4, 8 right side
 *         9, 10 two cameras in one picture  0 none
 *
 * Read from how released programs treat the stream (NOTICE). Recordings of a
 * G05 have 3 and 4 alone when asked for, else 9 (front and rear) and 10 (left
 * and right) in turn. Anything else - another UUID, another application,
 * another number - is no camera: such a picture is never shown. */
#ifndef SIDECAM_CAM_TAG_H
#define SIDECAM_CAM_TAG_H

#include <stddef.h>
#include <stdint.h>

namespace sidecam {

enum class Camera : uint8_t { None, Front, Rear, Left, Right, Two };

const char *name_of(Camera c);

struct Tag {
    uint8_t raw[4] = {0, 0, 0, 0};   /* the four bytes as sent, for the log */
    Camera camera = Camera::None;
};

/* The tags in one SEI NAL unit (from its header byte, without a start code;
 * emulation prevention bytes still in it): how many, *out the last one. 0 for
 * any other NAL unit. */
int parse_tags(const uint8_t *nal, size_t len, Tag *out);

/* The tag of an access unit in Annex-B form: false, and camera None, when it
 * has none, or two that name different cameras. */
bool tag_of_au(const uint8_t *au, size_t size, Tag *out);

/* A tag's SEI NAL unit, as the camera unit writes one (for tests): at most 32
 * bytes into out, its length returned. */
size_t write_tag(uint8_t *out, uint8_t application, uint8_t view);

}  // namespace sidecam

#endif
