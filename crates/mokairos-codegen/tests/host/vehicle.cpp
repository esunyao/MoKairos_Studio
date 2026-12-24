#include <cassert>
#include "mk_hud.hpp"
#include "board_io.h"
#include "vehicle_ui.hpp"
#include "logic/power.h"

namespace vehicle {
Protocol protocol{};
Battery battery;
static Port port;
Port* link = &port;
Port* uart = &port;

float Battery::sample(float raw, float gain, float offset) {
    assert(this == &battery && raw == pct && gain == 8.0f && offset == 20.0f);
    ++samples;
    return scaled(raw, gain, offset);
}

uint16_t RobotId() {
    return protocol.robot_status.robot_id;
}

bool Port::IsOnline() const {
    assert(this == &port);
    return IsConnected() != 0;
}

size_t Port::Transmit(uint16_t cmd, const void* data, size_t len) {
    assert(this == &port);
    CapturePayload(cmd, data, len);
    if (result == SHORT_WRITE) return len;  // payload accepted, outer frame incomplete
    return result == COMPLETE ? len + 9 : 0;
}

int32_t Port::Write(const uint8_t* buf, uint32_t len) {
    assert(this == &port);
    CaptureFrame(buf, len);
    if (result == NEGATIVE_WRITE) return -1;
    if (result == SHORT_WRITE) return static_cast<int32_t>(len - 1);
    return result == COMPLETE ? static_cast<int32_t>(len) : 0;
}

bool Port::Accept(size_t len, const void* buf) {
    assert(this == &port);
    CaptureFrame(static_cast<const uint8_t*>(buf), len);
    return result == COMPLETE;
}
}  // namespace vehicle

void SetRobotId(uint16_t id) {
    vehicle::protocol.robot_status.robot_id = id;
}

void SetCharge(float pct) {
    vehicle::battery.pct = pct;
}

#ifdef TEST_API
static mk_hud_tx_t send_payload(void* ctx, uint16_t cmd, const uint8_t* data, size_t len) {
    assert(ctx == vehicle::link);
    CapturePayload(cmd, data, len);
    return TxResult();
}

static mk_hud_tx_t write_frame(void* ctx, const uint8_t* buf, size_t len) {
    assert(ctx == vehicle::uart);
    CaptureFrame(buf, len);
    return TxResult();
}

static uint16_t robot_id(void* ctx) {
    assert(ctx == vehicle::link);
    return vehicle::RobotId();
}

static int online(void* ctx) {
    assert(ctx == vehicle::link);
    return static_cast<vehicle::Port*>(ctx)->IsOnline();
}

static int ready(void* ctx) {
    assert(ctx == vehicle::link);
    return PortReady();
}
#endif

void StartHud() {
#ifdef TEST_API
    mokairos::mk_hud::Port port{send_payload, write_frame, nullptr, online, ready, vehicle::link};
    assert(mk_hud_init(nullptr) == 0);
    assert(mk_hud_init(&port) == 0);
    port.robot_id = robot_id;
#ifdef TEST_FRAME
    port.write = nullptr;
    assert(mk_hud_init(&port) == 0);
    port.write = write_frame;
    port.send = nullptr;
#else
    port.send = nullptr;
    assert(mk_hud_init(&port) == 0);
    port.send = send_payload;
    port.write = nullptr;
#endif
    assert(mokairos::mk_hud::Init(port) == 1);
    port = {};  // only the borrowed instance, not the table, must outlive init
#else
    assert(mokairos::mk_hud::Init() == 1);
#endif
}

mk_hud_poll_t FirstPoll() {
#ifdef TEST_API
    return mokairos::mk_hud::Poll(ClockMs());
#else
    return mokairos::mk_hud::Poll();
#endif
}
