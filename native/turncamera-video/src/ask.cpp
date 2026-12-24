// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 SzymonStach19
#include "ask.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <algorithm>
#include <map>

namespace sidecam {

namespace {

struct Value {
    enum Kind { Null, Bool, Number, String } kind = Null;
    bool b = false;
    double n = 0;
    std::string s;
};
using Values = std::map<std::string, Value>;

/* A JSON object into "key" or "key.inner" names; arrays are passed over. */
class Reader {
public:
    explicit Reader(const std::string &t) : t_(t) {}
    bool read(Values *out)
    {
        space();
        if (!object("", 0, out))
            return false;
        space();
        return i_ == t_.size();
    }

private:
    static const int kDepth = 4;
    void space()
    {
        while (i_ < t_.size() && (t_[i_] == ' ' || t_[i_] == '\t' || t_[i_] == '\r' || t_[i_] == '\n'))
            i_++;
    }
    bool take(char c)
    {
        if (i_ < t_.size() && t_[i_] == c) {
            i_++;
            return true;
        }
        return false;
    }
    bool word(const char *w)
    {
        const std::string s(w);
        if (t_.compare(i_, s.size(), s) != 0)
            return false;
        i_ += s.size();
        return true;
    }
    bool string(std::string *out)
    {
        if (!take('"'))
            return false;
        out->clear();
        while (i_ < t_.size()) {
            const char c = t_[i_++];
            if (c == '"')
                return true;
            if ((unsigned char)c < 0x20)
                return false;
            if (c != '\\') {
                *out += c;
                continue;
            }
            if (i_ >= t_.size())
                return false;
            const char e = t_[i_++];
            if (e == 'u') {            /* no ask needs one: kept as a mark */
                if (i_ + 4 > t_.size())
                    return false;
                i_ += 4;
                *out += '?';
            } else if (e == '"' || e == '\\' || e == '/') {
                *out += e;
            } else if (e == 'n' || e == 't' || e == 'r' || e == 'b' || e == 'f') {
                *out += ' ';
            } else {
                return false;
            }
        }
        return false;
    }
    bool value(const std::string &key, int depth, Values *out)
    {
        space();
        if (i_ >= t_.size())
            return false;
        Value v;
        const char c = t_[i_];
        if (c == '{')
            return object(key + ".", depth + 1, out);
        if (c == '[')
            return array(key, depth + 1, out);
        if (c == '"') {
            v.kind = Value::String;
            if (!string(&v.s))
                return false;
        } else if (c == 't' || c == 'f') {
            v.kind = Value::Bool;
            v.b = c == 't';
            if (!word(v.b ? "true" : "false"))
                return false;
        } else if (c == 'n') {
            if (!word("null"))
                return false;
        } else if (c == '-' || (c >= '0' && c <= '9')) {
            const char *from = t_.c_str() + i_;
            char *end = nullptr;
            v.kind = Value::Number;
            v.n = strtod(from, &end);
            if (end == from || !isfinite(v.n))
                return false;
            i_ += (size_t)(end - from);
        } else {
            return false;
        }
        if (out)
            (*out)[key] = v;
        return true;
    }
    bool array(const std::string &key, int depth, Values *)
    {
        if (depth > kDepth || !take('['))
            return false;
        space();
        if (take(']'))
            return true;
        do {
            if (!value(key, depth, nullptr))
                return false;
            space();
        } while (take(','));
        return take(']');
    }
    bool object(const std::string &under, int depth, Values *out)
    {
        if (depth > kDepth || !take('{'))
            return false;
        space();
        if (take('}'))
            return true;
        do {
            space();
            std::string key;
            if (!string(&key))
                return false;
            space();
            if (!take(':') || !value(under + key, depth, out))
                return false;
            space();
        } while (take(','));
        return take('}');
    }

    const std::string &t_;
    size_t i_ = 0;
};

/* A number in its range; else what it is without one. */
bool number(const Values &v, const char *key, double lo, double hi, double *out)
{
    const auto it = v.find(key);
    if (it == v.end() || it->second.kind != Value::Number || it->second.n < lo || it->second.n > hi)
        return false;
    *out = it->second.n;
    return true;
}

std::string quoted(const std::string &s)
{
    std::string out = "\"";
    for (const char c : s) {
        if (c == '"' || c == '\\')
            out += '\\';
        out += (unsigned char)c < 0x20 ? ' ' : c;
    }
    return out + "\"";
}

}  // namespace

Ask parse_ask(const std::string &line, std::string *err)
{
    Ask a;
    Values v;
    err->clear();
    if (line.size() > kMaxLine || !Reader(line).read(&v)) {
        *err = "not a JSON object";
        return a;
    }
    const std::string op = v.count("op") && v["op"].kind == Value::String ? v["op"].s : "";
    if (op == "hello") {
        a.op = Ask::Hello;
    } else if (op == "hide") {
        a.op = Ask::Hide;
    } else if (op == "sample") {
        double n = 6;
        number(v, "secs", 1, 20, &n);
        a.op = Ask::Sample;
        a.secs = (int)n;
    } else if (op == "show") {
        const std::string cam = v.count("camera") && v["camera"].kind == Value::String ? v["camera"].s : "";
        a.show.camera = cam == "left" ? Camera::Left : cam == "right" ? Camera::Right : Camera::None;
        if (a.show.camera == Camera::None) {
            *err = "show: camera is left or right";
            return a;
        }
        double x, y, w, h, n;
        if (!number(v, "box.x", 0, kMapW, &x) || !number(v, "box.y", 0, kMapH, &y) || !number(v, "box.w", 64, kMapW, &w) ||
            !number(v, "box.h", 64, kMapH, &h) || x + w > kMapW || y + h > kMapH) {
            *err = "show: the box is not on the map";
            return a;
        }
        a.show.box.x = (int)x;
        a.show.box.y = (int)y;
        a.show.box.w = (uint32_t)w & ~3u;
        a.show.box.h = (uint32_t)h & ~1u;
        /* By the box from here on. */
        const double left = a.show.box.x, right = left + a.show.box.w;
        const auto there = [&](const std::string &part) { return v.count(part) || v.count(part + ".x") || v.count(part + ".w"); };
        if (there("lit")) {
            if (!number(v, "lit.x", left, right, &x) || !number(v, "lit.w", 1, right - x, &w)) {
                *err = "show: the lit part is not in the box";
                return a;
            }
            a.show.look.lit = (uint32_t)(x - left);
            a.show.look.lit_w = (uint32_t)w;
        }
        if (number(v, "zoom", 100, 400, &n))
            a.show.cut.zoom = (unsigned)n;
        if (number(v, "across", 0, 100, &n))
            a.show.cut.across = (unsigned)n;
        if (number(v, "down", 0, 100, &n))
            a.show.cut.down = (unsigned)n;
        if (v.count("mirror") && v["mirror"].kind == Value::Bool)
            a.show.cut.mirror = v["mirror"].b;
        a.show.lease_ms = number(v, "lease", 200, 5000, &n) ? (int64_t)n : 1500;
        a.op = Ask::Show;
    } else {
        *err = "not an ask: " + op.substr(0, 20);
    }
    return a;
}

std::string state_line(const Sidecam::Stats &s, const Report &r)
{
    char b[900];
    const std::string size = s.w ? std::to_string(s.w) + "x" + std::to_string(s.h) : "";
    snprintf(b, sizeof b,
             "{\"v\":1,\"version\":\"%s\",\"state\":{\"packets\":%llu,\"units\":%llu,\"gaps\":%llu,\"thrown\":%llu,\"sets\":%s,"
             "\"alone\":%s,\"decoded\":%llu,\"damage\":%u,\"pictures\":%llu,"
             "\"doubtful\":%llu,\"shown\":%s,\"fps\":%.1f,\"tag\":\"%02x%02x%02x%02x\",\"camera\":\"%s\",\"size\":\"%s\",\"keyMs\":%lld,"
             "\"firstMs\":%lld,\"decoder\":\"%s\",\"doubt\":\"%s\"",
             r.version, (unsigned long long)s.packets, (unsigned long long)s.units, (unsigned long long)s.gaps,
             (unsigned long long)s.thrown, s.sets ? "true" : "false", s.alone ? "true" : "false",
             (unsigned long long)s.decoded, s.flags, (unsigned long long)s.shown, (unsigned long long)s.doubtful, r.shown ? "true" : "false", r.fps,
             s.tag.raw[0], s.tag.raw[1], s.tag.raw[2], s.tag.raw[3], name_of(s.tag.camera), size.c_str(), (long long)s.start_every_ms,
             (long long)s.first_ms, r.decoder, s.why);
    std::string out = b;
    out += ",\"map\":" + quoted(r.map);
    if (!r.fault.empty())
        out += ",\"fault\":" + quoted(r.fault) + ",\"error\":" + quoted(r.why.substr(0, 200));
    if (!r.sample.empty())
        out += ",\"sample\":" + quoted(r.sample);
    return out + "}}";
}

}  // namespace sidecam
