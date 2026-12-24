# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 SzymonStach19
# Inside the container (Dockerfile): the program for the head unit, its check, and the test of that very file
# between the real cluster renderer and stand-ins for the head unit's libraries. `make car` and `make car-test`
# in the folder above start it.
#   OUT      where it all goes
#   RENDERER cluster-render's folder, for the test
#   ID       the sources' id, printed by --version
#   OLDER    build.sh: the names its older headers lack
OUT ?= /out
W := vendor/waze-on-cluster
C := vendor/cluster-render
VERSION := $(shell sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package/component.json)
INC := -Isrc -Icar -I$(W) -I$(C) -Itest $(OLDER)
# the head unit's processor (an Atom), and what its C library has (glibc 2.27, g++ 7's)
CAR := -std=c++14 -O3 -g0 -msse4.2 -mpopcnt -mtune=intel -fvisibility=hidden -ffunction-sections -fdata-sections -flto -pthread \
       -frandom-seed=turncamera-video -Wall -Wextra -Werror $(INC) -DSIDECAM_VERSION='"$(VERSION)"' -DSIDECAM_SOURCE='"$(ID)"'
LINK := -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2 -Wl,--gc-sections -Wl,--as-needed -Wl,-z,relro,-z,now
SRC := $(wildcard src/*.cpp car/*.cpp) $(addprefix $(W)/,nal_reader.cpp rtp_h264.cpp sps_info.cpp avb_source.cpp decoder_msdk.cpp) \
       $(addprefix $(C)/,client.cpp protocol.cpp yuv_atlas.cpp)
OBJ := $(patsubst %.cpp,$(OUT)/obj/%.o,$(SRC))
MFX := libmfxhw64.so
VA := libva.so.1
DRM := libva-drm.so.1
AVB := libias-media_transport-avb_ufipc_bridge.so.1
STUBS := $(addprefix $(OUT)/stub/,$(MFX) $(VA) $(DRM) $(AVB))
FAKES := $(addprefix $(OUT)/fake/,$(MFX) $(VA) $(DRM) $(AVB))

.PHONY: all test always
all: $(OUT)/turncamera-video
	sh docker/check.sh $(OUT)/turncamera-video $(W)/abi

# The sources' id is of every one of them, the headers too: another id, and all of it is built anew.
$(OUT)/id: always
	@mkdir -p $(@D)
	@echo '$(ID)' | cmp -s - $@ || echo '$(ID)' > $@

$(OUT)/obj/%.o: %.cpp $(OUT)/id
	@mkdir -p $(@D)
	g++ $(CAR) -c $< -o $@
$(OUT)/turncamera-video: $(OBJ) $(STUBS)
	g++ $(CAR) $(PIE) $(LINK) $(OBJ) $(STUBS) -ldl -o $@
	strip $@

# To link against: every name the head unit's library has, and nothing in it. Each carries the real SONAME.
$(OUT)/stub/$(MFX): ABI := libmfx
$(OUT)/stub/$(VA): ABI := libva
$(OUT)/stub/$(DRM): ABI := libva-drm
$(OUT)/stub/$(AVB): ABI := libias_avb
$(STUBS): $(OUT)/id
	@mkdir -p $(@D)
	awk -f docker/stub.awk $(W)/abi/$(ABI).symbols > $@.c
	gcc -w -shared -fno-builtin -Wl,-soname,$(@F) -o $@ $@.c

# To run with: the decoder's and the bus's stand-ins under the same names.
HOST := -std=c++14 -O2 -g0 -pthread -Wall -Wextra -Werror $(INC)
HEADERS := $(OUT)/id $(W)/fake_msdk.h $(wildcard test/*.h)
$(OUT)/fake/$(MFX): $(W)/fake_msdk.cpp $(W)/sps_info.cpp test/fake_hang.cpp $(HEADERS)
	@mkdir -p $(@D)
	g++ $(HOST) -fPIC -shared -Wl,-soname,$(@F) -o $@ $(filter %.cpp,$^)
$(OUT)/fake/$(VA) $(OUT)/fake/$(DRM): $(OUT)/fake/$(MFX)
	echo "" | gcc -shared -Wl,-soname,$(@F) -x c - -x none -Wl,--no-as-needed $< -o $@
$(OUT)/fake/$(AVB): test/fake_avb.cpp $(HEADERS)
	@mkdir -p $(@D)
	g++ $(HOST) -fPIC -shared -Wl,-soname,$(@F) -o $@ $(filter %.cpp,$^)

TESTED := $(patsubst %.cpp,$(OUT)/host/%.o,$(wildcard src/*.cpp) $(addprefix $(W)/,nal_reader.cpp rtp_h264.cpp sps_info.cpp) \
          $(addprefix $(C)/,client.cpp protocol.cpp) car/log.cpp car/port.cpp test/program_test.cpp)
$(OUT)/host/%.o: %.cpp $(HEADERS)
	@mkdir -p $(@D)
	g++ $(HOST) -c $< -o $@
$(OUT)/program_test: $(TESTED)
	g++ $(HOST) $^ -o $@

# its sockets lie in the container itself: in a folder shared with a Mac none can be made again after a killed program's
RUN := /tmp/run
test: all $(OUT)/program_test $(FAKES)
	$(MAKE) -C $(RENDERER) BUILD=$(OUT)/renderer $(OUT)/renderer/host/host_service
	[ -e /lib/ld-linux-x86-64.so.2 ] || ln -s /lib64/ld-linux-x86-64.so.2 /lib/ld-linux-x86-64.so.2
	mkdir -p /dev/dri $(RUN)/samples
	[ -e /dev/dri/renderD128 ] || ln -s /dev/null /dev/dri/renderD128
	LD_LIBRARY_PATH=$(OUT)/fake $(OUT)/program_test $(RUN) $(OUT)/renderer/host/host_service $(OUT)/turncamera-video /streams/left.h264 $(if $(ONLY),"$(ONLY)")
