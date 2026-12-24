#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# The test streams, encoded once by ffmpeg with x264 (the raw pictures come through a pipe), then the checks:
# streams.sh <stream_test> <folder>
set -e
T=$1
D=$2
mkdir -p "$D"
enc() { # a stream's name, x264's settings
    "$T" gen "$1" | ffmpeg -nostdin -loglevel error -y -f rawvideo -pix_fmt yuv420p -s 640x240 -r 30 -i pipe:0 -c:v libx264 -preset fast \
        -b:v 1200k -x264-params "scenecut=0:repeat-headers=1:threads=1:$2" -f h264 "$D/$1.h264"
}
if [ ! -f "$D/done" ] || [ "$T" -nt "$D/done" ]; then
    enc left 'bframes=0:ref=3:keyint=30:min-keyint=30' & a=$!
    enc turn1 'bframes=0:ref=1:keyint=30:min-keyint=30' & b=$!
    enc turn3 'bframes=0:ref=3:keyint=30:min-keyint=30' & c=$!
    enc change 'bframes=0:ref=3:keyint=600:min-keyint=600' & d=$!
    enc left_b 'bframes=2:b-adapt=0:ref=3:keyint=30:min-keyint=30' & e=$!
    enc turn_b 'bframes=2:b-adapt=0:ref=3:keyint=30:min-keyint=30' & f=$!
    enc left_s 'bframes=0:ref=3:keyint=30:min-keyint=30:slices=4' & g=$!
    enc turn_s 'bframes=0:ref=3:keyint=30:min-keyint=30:slices=4' & h=$!
    # with a start every 6 pictures; param: the second part has other parameter sets, and nothing in its pictures tells
    often='bframes=0:ref=3:keyint=6:min-keyint=6'
    enc loss "$often" & i=$!
    enc loss_s "$often:slices=4" & j=$!
    enc param_a "$often" & k=$!
    enc param_b "$often:chroma-qp-offset=6" & l=$!
    for p in $a $b $c $d $e $f $g $h $i $j $k $l; do wait "$p"; done
    cat "$D/param_a.h264" "$D/param_b.h264" > "$D/param.h264"
    touch "$D/done"
fi
# for the whole program (program_test.cpp): the camera unit's size, all of it moving and full of detail, with a camera's noise
[ -f "$D/motion.h264" ] || ffmpeg -nostdin -loglevel error -y \
    -f lavfi -i "mandelbrot=size=1280x480:rate=30:start_scale=0.004:end_scale=0.00002:end_pts=160:inner=convergence" -t 5 \
    -vf "noise=alls=8:allf=t,format=yuv420p" -c:v libx264 -preset fast -b:v 6000k \
    -x264-params "scenecut=0:repeat-headers=1:threads=1:bframes=0:ref=3:keyint=30:min-keyint=30" -f h264 "$D/motion.h264"
"$T" run "$D"
