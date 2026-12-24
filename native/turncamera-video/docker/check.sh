#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# Whether the head unit can load the program: check.sh <program> <folder of its libraries' *.symbols>
set -e
P=$1
ABI=$2
bad=0
no() {
    echo "check: $*"
    bad=1
}

readelf -lW "$P" | grep -q 'interpreter: /lib/ld-linux-x86-64.so.2' || no "another loader"

for lib in $(readelf -dW "$P" | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p'); do
    case $lib in
    libc.so.6 | libm.so.6 | libdl.so.2 | libpthread.so.0 | libstdc++.so.6 | libgcc_s.so.1 | ld-linux-x86-64.so.2) ;;
    libmfxhw64.so | libva.so.1 | libva-drm.so.1 | libias-media_transport-avb_ufipc_bridge.so.1) ;;
    *) no "needs $lib" ;;
    esac
done

# Every name it takes from elsewhere: of a version the head unit has, or in its libraries' lists.
readelf -W --dyn-syms "$P" | awk '$7 == "UND" && $8 != "" { print $8, $5 }' | sort -u > "$P.imports"
cat "$ABI"/*.symbols | awk '!/^#/ { print $1 }' | sort -u > "$P.known"
older() { # a version, the newest there is
    [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$2" ]
}
while read -r name bind; do
    case $name in
    *@*GLIBC_*) older "${name##*GLIBC_}" 2.27 || no "$name" ;;
    *@*GLIBCXX_*) older "${name##*GLIBCXX_}" 3.4.24 || no "$name" ;;
    *@*CXXABI_*) older "${name##*CXXABI_}" 1.3.11 || no "$name" ;;
    *@*GCC_*) older "${name##*GCC_}" 7.0.0 || no "$name" ;;
    *@*) no "$name: a version of what" ;;
    *) [ "$bind" = WEAK ] || grep -qxF "$name" "$P.known" || no "$name is not in the head unit's libraries" ;;
    esac
done < "$P.imports"

# A timed wait on a condition variable counts the wall clock, which the head unit sets while it runs: it can hang.
if grep -q '^pthread_cond_timedwait' "$P.imports"; then
    no "timed waits on a condition variable"
fi

# Nothing of the computer it was built on, or of its owner.
if strings -a "$P" | grep -i -E '/Users/|/home/|@gmail|@student|5UX[A-Z0-9]{14}'; then
    no "private words in it"
fi

[ $bad = 0 ] && echo "check: ok, $(wc -l < "$P.imports") names from elsewhere, $(wc -c < "$P") bytes"
exit $bad
