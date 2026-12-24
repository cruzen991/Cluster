# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# The head unit's C library and compiler age: Ubuntu 18.04 has glibc 2.27 and
# g++ 7.5. Pinned to the amd64 image.
FROM ubuntu:18.04@sha256:dca176c9663a7ba4c1f0e710986f5a25e672842963d95b960191e2d9f7185ebe
RUN apt-get update -q \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends g++ make binutils
