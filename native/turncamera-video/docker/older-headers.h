/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 cruzen991
 * For build.sh: names glibc 2.17's headers lack and the head unit's (2.27) has. Linux's own numbers (x86-64, fixed). */
#pragma once
#include <fcntl.h>
#include <sys/syscall.h>
#ifndef F_ADD_SEALS
#define F_ADD_SEALS 1033
#define F_GET_SEALS 1034
#define F_SEAL_SEAL 0x0001
#define F_SEAL_SHRINK 0x0002
#define F_SEAL_GROW 0x0004
#define F_SEAL_WRITE 0x0008
#endif
#ifndef MFD_CLOEXEC
#include <unistd.h>
#define MFD_CLOEXEC 0x0001U
#define MFD_ALLOW_SEALING 0x0002U
static inline int memfd_create(const char *name, unsigned flags) { return (int)syscall(319, name, flags); }
#endif
