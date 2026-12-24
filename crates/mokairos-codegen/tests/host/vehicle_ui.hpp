#pragma once
#include <stddef.h>
#include <stdint.h>

namespace vehicle {
struct Battery {
    Battery() = default;
    Battery(const Battery&) = delete;
    Battery& operator=(const Battery&) = delete;
    float pct = 0.25f;
    float sample(float raw, float gain, float offset);
};

struct Port {
    Port() = default;
    Port(const Port&) = delete;
    Port& operator=(const Port&) = delete;
    size_t Transmit(uint16_t cmd, const void* data, size_t len);
    int32_t Write(const uint8_t* buf, uint32_t len);
    bool Accept(size_t len, const void* buf);
    bool IsOnline() const;
};

struct Protocol {
    struct {
        uint16_t robot_id;
    } robot_status;
};

extern Protocol protocol;
extern Battery battery;
extern Port* link;
extern Port* uart;
uint16_t RobotId();
}  // namespace vehicle
