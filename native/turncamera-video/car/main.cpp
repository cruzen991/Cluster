// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "decoder.h"
#include "program.h"

int main(int argc, char **argv)
{
    sidecam::CarDecoder decoder;
    return sidecam::run_program(decoder, argc, argv);
}
