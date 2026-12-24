// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The program on a computer: all of it but the head unit's decoder, in whose
 * place is ffmpeg's, and its media bus (fake_avb.cpp). trouble.h is in its
 * way of making a picture ready. */
#include "av_decoder.h"
#include "program.h"
#include "trouble.h"

int main(int argc, char **argv)
{
    av_log_set_level(AV_LOG_QUIET);
    AvDecoder decoder;
    decoder.each = [](const uint8_t *, size_t, const AVFrame *) { test_trouble(); };
    return sidecam::run_program(decoder, argc, argv);
}
