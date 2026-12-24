#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# One short number for all the head unit's program is built from: `turncamera-video --version` prints it, so the file in
# package/ can be held against the sources beside it (test/mx_turncamera/package.test.js).
cd "$(dirname "$0")/.." || exit 1
export LC_ALL=C
files() {
    find src car vendor -type f \( -name '*.h' -o -name '*.cpp' -o -name '*.symbols' \) ! -name 'fake_msdk.*' | sort
    echo docker/Dockerfile
    echo docker/car.mk
    echo docker/stub.awk
}
all() {
    files | while read -r f; do
        echo "== $f"
        cat "$f"
    done
    grep '"version"' package/component.json
}
if command -v sha256sum > /dev/null; then all | sha256sum | cut -c1-12; else all | shasum -a 256 | cut -c1-12; fi
