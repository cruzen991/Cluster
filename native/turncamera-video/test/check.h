// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
/* The tests' checks: the first one that fails ends its test with its line. */
#ifndef SIDECAM_CHECK_H
#define SIDECAM_CHECK_H

#include <functional>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

struct Failed : std::runtime_error {
    explicit Failed(const std::string &s) : std::runtime_error(s) {}
};
#define CHECK(c) \
    do { if (!(c)) throw Failed(std::string(__FILE__) + ":" + std::to_string(__LINE__) + ": " #c); } while (0)
#define EQUAL(a, b) \
    do { \
        const auto a_ = (a); \
        const auto b_ = (b); \
        if (!(a_ == b_)) { \
            std::ostringstream o_; \
            o_ << __FILE__ << ":" << __LINE__ << ": " #a " is " << a_ << ", not " << b_; \
            throw Failed(o_.str()); \
        } \
    } while (0)

using Tests = std::vector<std::pair<std::string, std::function<void()>>>;
inline int run(const Tests &tests)
{
    int failed = 0;
    for (const auto &t : tests) {
        try {
            t.second();
        } catch (const std::exception &e) {
            failed++;
            std::cout << "FAIL " << t.first << "\n  " << e.what() << "\n";
        }
    }
    std::cout << tests.size() - (size_t)failed << " passed, " << failed << " failed\n";
    return failed ? 1 : 0;
}

#endif
