#include <assert.h>
#include "board_io.h"

void mk_hud_custom_on_session_start(void) {
    assert(!mk_hud_is_ready());
    assert(mk_hud_robot_id() == 3);
    Record('S');
}

void mk_hud_custom_on_frame_ready(mk_hud_frame_t frame) {
    assert(mk_hud_is_ready());
    assert(frame == 0);
    Record('R');
}

void mk_hud_custom_on_tick(uint32_t now_ms) {
    assert(mk_hud_is_ready());
    assert(now_ms == ClockMs());
#ifndef TEST_API
    static unsigned ticks;
    ++ticks;
    assert(samples == ticks);
#endif
    Record('K');
}
