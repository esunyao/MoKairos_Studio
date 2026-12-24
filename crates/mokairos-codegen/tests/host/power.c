#include "logic/power.h"

/* 将电量比例换算为电压，保留源文件内的 C 转义。 */
const char battery_unit[] = "V\n";

float scaled(float raw, float gain, float offset) {
    return raw * gain + offset;
}

mk_hud_color_t battery_color(float voltage) {
    return voltage < 23.0f ? MK_HUD_COLOR_PINK : MK_HUD_COLOR_GREEN;
}
