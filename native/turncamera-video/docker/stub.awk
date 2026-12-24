# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# A library's list of names ("name TYPE size") as C to link against: the names, and nothing behind them.
/^#/ || NF < 3 { next }
$2 == "FUNC" { print "void " $1 "(void) {}"; next }
{ print "const unsigned char " $1 "[" ($3 > 0 ? $3 : 1) "] = {0};" }
