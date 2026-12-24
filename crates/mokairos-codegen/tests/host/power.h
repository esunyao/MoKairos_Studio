#pragma once
#include "mk_hud.h"

#ifdef __cplusplus
extern "C" {
#endif
float scaled(float raw, float gain, float offset);
mk_hud_color_t battery_color(float voltage);
#ifdef __cplusplus
}
#endif
