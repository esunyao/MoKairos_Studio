#pragma once
#include "main.h"
#include "bsp_uart.h"
#ifndef VEHICLE_UART
#include "referee.h"
#include "seasons/2027/protocol.h"
#endif

namespace vehicle {
extern bsp::UART* uart;
#ifdef VEHICLE_UART
uint16_t RobotId();
#else
extern referee::v2027::Protocol protocol;
extern referee::Referee* link;
#endif

#ifndef VEHICLE_API
struct Battery {
    Battery() = default;
    Battery(const Battery&) = delete;
    Battery& operator=(const Battery&) = delete;
    float pct = 0.25f;
    float sample(float raw, float gain, float offset) const;
};
extern Battery battery;
#endif
}  // namespace vehicle
