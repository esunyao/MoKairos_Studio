#include "vehicle_ui.hpp"
#include "cmsis_os.h"
#include "mk_hud.h"
#include "logic/power.h"

namespace vehicle {
bsp::UART* uart = nullptr;
#ifdef VEHICLE_UART
uint16_t RobotId() { return 3; }
#else
referee::v2027::Protocol protocol;
referee::Referee* link = nullptr;
#endif

#ifdef VEHICLE_API
static mk_hud_tx_t Send(void* ctx, uint16_t cmd, const uint8_t* data, size_t len) {
    const size_t accepted = static_cast<referee::Referee*>(ctx)->Transmit(cmd, data, len);
    return accepted == len + 9 ? MK_HUD_TX_ACCEPTED : MK_HUD_TX_FAULT;
}

static uint16_t RobotId(void*) { return protocol.robot_status.robot_id; }
static int Online(void* ctx) { return static_cast<referee::Referee*>(ctx)->IsOnline(); }
#else
Battery battery;
float Battery::sample(float raw, float gain, float offset) const {
    return scaled(raw, gain, offset);
}
#endif
}  // namespace vehicle

void RM_RTOS_Init(void) {
    vehicle::uart = new bsp::UART(&huart6);
    vehicle::uart->SetupRx(300);
    vehicle::uart->SetupTx(300);
#ifndef VEHICLE_UART
    vehicle::link = new referee::Referee(vehicle::uart, vehicle::protocol);
#endif
}

void RM_RTOS_Threads_Init(void) {}

void RM_RTOS_Default_Task(const void* arg) {
    UNUSED(arg);
#ifdef VEHICLE_API
    const mk_hud_port_t port = {
        vehicle::Send, nullptr, vehicle::RobotId, vehicle::Online, nullptr, vehicle::link
    };
    if (!mk_hud_init(&port)) return;
#else
    if (!mk_hud_init()) return;
#endif
    for (;;) {
#ifdef VEHICLE_API
        mk_hud_update_battery(0.25f, 8.0f, 20.0f);
#else
        vehicle::battery.pct = 0.25f;
#endif
        mk_hud_poll(HAL_GetTick());
        osDelay(1);
    }
}
