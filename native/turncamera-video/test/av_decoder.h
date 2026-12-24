// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* ffmpeg's H.264 decoder as the tests' VideoDecoder: real pictures on a
 * computer, with what is missing in them filled from the picture before, as
 * the head unit's does. What it only marks, without an error in it, has no IDR
 * picture (or the like) before it to count from. */
#ifndef SIDECAM_AV_DECODER_H
#define SIDECAM_AV_DECODER_H

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/log.h>
}
#include <string.h>
#include <functional>
#include <string>

#include "check.h"
#include "sidecam.h"

struct AvDecoder : sidecam::VideoDecoder {
    AVCodecContext *c = nullptr;
    AVPacket *pkt = av_packet_alloc();
    AVFrame *f = av_frame_alloc();
    int64_t given = 0;
    bool tells = true;           /* damaged pictures are flagged; false: the decoder keeps it to itself */
    std::function<void(const uint8_t *au, size_t size, const AVFrame *f)> each;      /* picture wanted */

    AvDecoder() { reset(); }
    AvDecoder(const AvDecoder &) = delete;
    AvDecoder &operator=(const AvDecoder &) = delete;
    ~AvDecoder() override
    {
        avcodec_free_context(&c);
        av_packet_free(&pkt);
        av_frame_free(&f);
    }
    const char *name() const override { return "ffmpeg"; }
    void reset() override
    {
        const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_H264);
        avcodec_free_context(&c);
        c = avcodec_alloc_context3(codec);
        c->flags |= AV_CODEC_FLAG_OUTPUT_CORRUPT;
        c->thread_count = 1;
        CHECK(avcodec_open2(c, codec, nullptr) == 0);
        given = 0;
    }
    /* size 0: the end, what is still held comes out. */
    bool give(const uint8_t *au, size_t size)
    {
        if (!size)
            return avcodec_send_packet(c, nullptr) == 0;
        CHECK(av_new_packet(pkt, (int)size) == 0);
        memcpy(pkt->data, au, size);
        pkt->pts = ++given;
        const int r = avcodec_send_packet(c, pkt);
        av_packet_unref(pkt);
        return r == 0;
    }
    bool feed(const uint8_t *au, size_t size, bool picture, const Sink &sink, std::string *err) override
    {
        if (!give(au, size)) {
            *err = "not decoded";
            return false;
        }
        while (avcodec_receive_frame(c, f) == 0) {
            if (!picture)
                continue;
            if (each)
                each(au, size, f);
            Picture p;
            p.planes.y = f->data[0];
            p.planes.u = f->data[1];
            p.planes.v = f->data[2];
            p.planes.y_pitch = (size_t)f->linesize[0];
            p.planes.c_pitch = (size_t)f->linesize[1];
            p.planes.w = (uint32_t)f->width;
            p.planes.h = (uint32_t)f->height;
            p.held = (int)(given - f->pts);
            if (tells && f->decode_error_flags)
                p.damage = sidecam::Picker::Damaged;
            else if (tells && (f->flags & AV_FRAME_FLAG_CORRUPT))
                p.damage = sidecam::Picker::Refs;
            p.flags = (unsigned)f->decode_error_flags;
            sink(p);
        }
        return true;
    }
};

#endif
