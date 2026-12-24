#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 cruzen991
# The head unit's program without Docker, into package/:   sh build.sh <folder of a conda-forge g++ 7.5>
# That folder:  micromamba create -p <folder> -c conda-forge gxx_impl_linux-64=7.5.0 sysroot_linux-64=2.17
# (the head unit has glibc 2.27 and g++ 7's library; docker/check.sh holds the file against them).
set -e
cd "$(dirname "$0")"
OUT=$PWD/build/car
mkdir -p "$OUT/bin"
for t in g++ gcc ld strip readelf strings ar gcc-ar gcc-nm nm; do
    [ -x "$1/bin/x86_64-conda-linux-gnu-$t" ] && ln -sf "$1/bin/x86_64-conda-linux-gnu-$t" "$OUT/bin/$t"
done
PATH=$OUT/bin:$PATH
export PATH
# Conda's compiler writes its own folder into what it links, as a place to look for libraries: not wanted in the car.
g++ -dumpspecs | sed 's/%{![^{}]*:-rpath [^{}]*}//g; s/-rpath [^ %{}]*//g' > "$OUT/specs"
# What Ubuntu's compiler does by itself and conda's does not.
SAFE="-fPIE -fstack-protector-strong -D_FORTIFY_SOURCE=2"
make -f docker/car.mk -j2 OLDER="-specs=$OUT/specs -include docker/older-headers.h $SAFE" PIE=-pie OUT="$OUT" ID="$(sh docker/source-id.sh)" all
if readelf -dW "$OUT/turncamera-video" | grep -E 'RPATH|RUNPATH'; then
    echo "a folder of this computer is in it"
    exit 1
fi
cp "$OUT/turncamera-video" COPYING NOTICE package/
cp vendor/cluster-render/LICENSE package/LICENSE-MPL-2.0.txt
cp vendor/waze-on-cluster/mfx/LICENSE package/LICENSE-MFX-MIT.txt
chmod 755 package/turncamera-video
