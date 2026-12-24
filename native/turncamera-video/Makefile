# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# turncamera-video. See README.md.
#
#   make -j test      the parts and the whole way of a picture, on the host, with the address and
#                     undefined-behaviour sanitizers; with ffmpeg (its program and its libraries) also
#                     real H.264 streams of two cameras, with and without lost packets
#   make -j4 program RENDERER=<cluster-render's host_service>
#                     the whole program (with ffmpeg's decoder) between the real cluster renderer, a
#                     pretend Waze, a camera unit and the app
#   make car          the head unit's program, in a container (Docker), and whether it can be loaded there
#   make car-test RENDERER_SRC=<cluster-render's folder>
#                     that very file through the same scenes as `program`, in the container
#                     (ONLY=<scene>: one of them)
#   make package      the same file into package/, which is what the Store installs
CXX ?= c++
B := build
W := vendor/waze-on-cluster
C := vendor/cluster-render
SAN := -fsanitize=address,undefined -fno-sanitize-recover=all
INC := -Isrc -Icar -I$(W) -I$(C) -Itest
CXXFLAGS := -std=c++14 -O2 -g -Wall -Wextra -Werror $(SAN) $(INC) -MMD -MP
CORE := $(patsubst %.cpp,$(B)/%.o,$(wildcard src/*.cpp) $(W)/nal_reader.cpp $(W)/rtp_h264.cpp $(W)/sps_info.cpp)
SCREEN := $(patsubst %.cpp,$(B)/%.o,car/log.cpp car/port.cpp car/screen.cpp $(C)/client.cpp $(C)/protocol.cpp)
AV := $(shell pkg-config --cflags --libs libavcodec libavutil 2>/dev/null)
FFMPEG := $(shell command -v ffmpeg 2>/dev/null)
IMAGE := turncamera-video-build:1

.PHONY: test unit port screen decoder streams program car car-test package image clean
test: unit port screen decoder $(if $(and $(AV),$(FFMPEG)),streams)
unit: $(B)/unit_test
	$(B)/unit_test
port: $(B)/port_test
	@mkdir -p $(B)/port
	$(B)/port_test $(B)/port
screen: $(B)/screen_test
	@mkdir -p $(B)/screen
	$(B)/screen_test $(B)/screen
decoder: $(B)/decoder_test
	@mkdir -p $(B)/decoder
	$(B)/decoder_test $(B)/decoder
streams: $(B)/stream_test
	sh test/streams.sh $(B)/stream_test $(B)/streams

SCENES := picture steady sides asks stops taken hangs slow motion hud sample
program: $(SCENES:%=program-%)
program-%: $(B)/program_test $(B)/turncamera-video-host
	@test -n "$(RENDERER)" || { echo "RENDERER=<path of cluster-render's host_service>"; exit 1; }
	@test -f $(B)/streams/left.h264 || { echo "make streams first"; exit 1; }
	@mkdir -p $(B)/program/$*/samples
	@$(B)/program_test $(B)/program/$* $(RENDERER) $(B)/turncamera-video-host $(B)/streams/left.h264 $* > $(B)/program/$*/log 2>&1 \
	    && { echo "$*: ok"; grep '^  ' $(B)/program/$*/log || true; } || { cat $(B)/program/$*/log; echo "$*: FAILED"; exit 1; }

# ---- the head unit's program (docker/car.mk, inside the container) ----
IN := docker run --rm --init --platform linux/amd64 -v "$(CURDIR)":/src:ro -v "$(CURDIR)/$(B)/linux":/out -w /src
ID = $(shell sh docker/source-id.sh)
image:
	@docker image inspect $(IMAGE) > /dev/null 2>&1 || docker build --platform linux/amd64 -t $(IMAGE) docker
	@mkdir -p $(B)/linux
car: image
	$(IN) $(IMAGE) make -f docker/car.mk -j8 ID=$(ID)
car-test: image
	@test -d "$(RENDERER_SRC)" || { echo "RENDERER_SRC=<cluster-render's folder>"; exit 1; }
	@test -f $(B)/streams/left.h264 || { echo "make streams first"; exit 1; }
	$(IN) -v "$(RENDERER_SRC)":/renderer:ro -v "$(CURDIR)/$(B)/streams":/streams:ro $(IMAGE) \
	    make -f docker/car.mk -j8 ID=$(ID) RENDERER=/renderer ONLY=$(ONLY) test
package: car
	cp $(B)/linux/turncamera-video COPYING NOTICE package/
	cp $(C)/LICENSE package/LICENSE-MPL-2.0.txt
	cp $(W)/mfx/LICENSE package/LICENSE-MFX-MIT.txt
	chmod 755 package/turncamera-video

$(B)/%.o: %.cpp
	@mkdir -p $(@D)
	$(CXX) $(CXXFLAGS) -c $< -o $@
$(B)/test/stream_test.o $(B)/test/host_main.o: CXXFLAGS += $(shell pkg-config --cflags libavcodec libavutil 2>/dev/null)
$(B)/unit_test: $(CORE) $(B)/test/unit_test.o
	$(CXX) $(CXXFLAGS) $^ -o $@
$(B)/port_test: $(CORE) $(patsubst %,$(B)/%.o,car/log car/port test/port_test)
	$(CXX) $(CXXFLAGS) $^ -o $@
$(B)/screen_test: $(CORE) $(SCREEN) $(B)/test/screen_test.o
	$(CXX) $(CXXFLAGS) $^ -o $@
$(B)/decoder_test: $(CORE) $(patsubst %,$(B)/%.o,car/log car/decoder $(W)/decoder_msdk $(W)/fake_msdk $(C)/yuv_atlas test/decoder_test)
	$(CXX) $(CXXFLAGS) $^ -o $@
$(B)/stream_test: $(CORE) $(B)/test/stream_test.o
	$(CXX) $(CXXFLAGS) $^ $(shell pkg-config --libs libavcodec libavutil 2>/dev/null) -o $@
$(B)/program_test: $(CORE) $(SCREEN) $(B)/test/program_test.o
	$(CXX) $(CXXFLAGS) $^ -o $@
$(B)/turncamera-video-host: $(CORE) $(SCREEN) $(patsubst %,$(B)/%.o,car/program car/stream $(W)/avb_source test/fake_avb test/host_main)
	$(CXX) $(CXXFLAGS) $^ $(shell pkg-config --libs libavcodec libavutil 2>/dev/null) -o $@
clean:
	rm -rf $(B)
-include $(shell find $(B) -name '*.d' 2>/dev/null)
