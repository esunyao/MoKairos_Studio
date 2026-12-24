#include <assert.h>
#include <math.h>
#include <string.h>
#include "board_io.h"

write_result_t result = COMPLETE;
unsigned samples;
static uint32_t clock_ms;
static int online;
static int ready = 1;
static int locked;
static unsigned locks;
static unsigned attempts;
static uint8_t payload[128];
static size_t payload_len;
static char events[8];
static size_t event_count;

void Record(char event) {
    assert(event_count + 1 < sizeof(events));
    events[event_count++] = event;
}

uint32_t ClockMs(void) { return clock_ms; }
int PortReady(void) { return ready; }
int IsConnected(void) { return online; }

void BoardLock(void) {
    assert(!locked);
    ++locks;
    locked = 1;
}

void BoardUnlock(void) {
    assert(locked);
    locked = 0;
}

static uint16_t le16(const uint8_t* p) {
    return (uint16_t)(p[0] | (uint16_t)p[1] << 8);
}

static uint32_t le32(const uint8_t* p) {
    return le16(p) | (uint32_t)le16(p + 2) << 16;
}

/* Bitwise oracle, independent of the generated runtime's lookup tables. */
static uint16_t crc(const uint8_t* p, size_t count, uint16_t value, uint16_t polynomial) {
    while (count-- != 0) {
        value ^= *p++;
        for (int bit = 0; bit < 8; ++bit) {
            value = (uint16_t)((value >> 1) ^ ((value & 1) ? polynomial : 0));
        }
    }
    return value;
}

static unsigned crc8_calls, crc16_calls, seq_calls;

void AppendHeaderCrc(uint8_t* buf, size_t len) {
    assert(len == 5);
    ++crc8_calls;
    buf[4] = (uint8_t)crc(buf, 4, 0xff, 0x8c);
}

void AppendFrameCrc(uint32_t len, uint8_t* buf) {
    assert(len == le16(buf + 1) + 9u);
    ++crc16_calls;
    const uint16_t sum = crc(buf, len - 2, 0xffff, 0x8408);
    buf[len - 2] = (uint8_t)sum;
    buf[len - 1] = (uint8_t)(sum >> 8);
}

uint8_t NextSequence(void) {
    return (uint8_t)(0x70 + seq_calls++);
}

void CapturePayload(uint16_t cmd, const void* data, size_t len) {
    assert(!locked && cmd == 0x0301 && len >= 6 && len <= sizeof(payload));
    memcpy(payload, data, len);
    payload_len = len;
    assert(le16(payload + 2) == 3 && le16(payload + 4) == 0x0103);
    Record('T');
    ++attempts;
}

void CaptureFrame(const uint8_t* buf, size_t len) {
    assert(len >= 9 && buf[0] == 0xa5 && le16(buf + 1) == len - 9);
    if (attempts == 0) assert(len == 60);
#ifdef TEST_CONTEXT
    assert(buf[3] == 0x70 + attempts);
    assert(crc8_calls == attempts + 1 && crc16_calls == attempts + 1 && seq_calls == attempts + 1);
#else
    assert(buf[3] == attempts);
#endif
    assert(buf[4] == crc(buf, 4, 0xff, 0x8c));
    assert(le16(buf + len - 2) == crc(buf, len - 2, 0xffff, 0x8408));
    CapturePayload(le16(buf + 5), buf + 7, len - 9);
}

mk_hud_tx_t TxResult(void) {
    if (result == BUSY) return MK_HUD_TX_BUSY;
    return result == COMPLETE ? MK_HUD_TX_ACCEPTED : MK_HUD_TX_FAULT;
}

static int uart_instance;
void* uart_ctx = &uart_instance;

mk_hud_tx_t WriteRefereeUart(void* context, const uint8_t* buf, size_t len) {
    assert(context == &uart_instance);
    CaptureFrame(buf, len);
    return TxResult();
}

static void poll_at(uint32_t ms, mk_hud_poll_t expected, const char* expected_events) {
    event_count = 0;
    clock_ms = ms;
    const mk_hud_poll_t actual = ms == 100 ? FirstPoll() : mk_hud_poll(ms);
    events[event_count] = '\0';
    assert(actual == expected);
    assert(strcmp(events, expected_events) == 0);
    assert(!locked);
}

static void check_modify(void) {
    assert(payload_len == 36 && le16(payload) == 0x0102);
    unsigned kinds = 0;
    for (size_t i = 6; i < payload_len; i += 15) {
        const uint32_t attrs = le32(payload + i + 3);
        const uint32_t value = le32(payload + i + 11);
        assert((attrs & 7) == 2);  // Modify
        switch ((attrs >> 3) & 7) {
            case 0:  // line
                assert(((value >> 10) & 0x7ff) == 800);
                assert(((attrs >> 10) & 0xf) == MK_HUD_COLOR_PINK);
                kinds |= 1;
                break;
            case 5:  // float, thousandths
                assert(value == 22000);
                kinds |= 2;
                break;
            default: assert(0);
        }
    }
    assert(kinds == 3);
}

int main(void) {
    StartHud();
    poll_at(0, MK_HUD_POLL_IDLE, "");
    online = 1;
    SetRobotId(7);  // no operator client
    poll_at(10, MK_HUD_POLL_IDLE, "");
    SetRobotId(3);
    poll_at(100, MK_HUD_POLL_SENT, "ST");
    assert(attempts == 1 && payload_len == 51 && le16(payload) == 0x0110);
    assert(memcmp(payload + 21, "CAP-12345678901234567890123456", 30) == 0);
    poll_at(120, MK_HUD_POLL_DEFERRED, "");
    ready = 0;
    poll_at(150, MK_HUD_POLL_DEFERRED, "");
    ready = 1;
    poll_at(150, MK_HUD_POLL_SENT, "TR");
    assert(attempts == 2 && payload_len == 36 && mk_hud_is_ready());
    assert(le16(payload) == 0x0102 && (payload[9] & 7) == 1);
    assert(samples == 0);

#ifdef TEST_API
    assert(mk_hud_update_battery(0.25f, 8.0f, 20.0f) == 1);
#else
    assert(locks > 0);
#endif
#if defined(TEST_API) || defined(TEST_CONTEXT)
    result = BUSY;
    poll_at(200, MK_HUD_POLL_DEFERRED, "KT");
    check_modify();
    result = COMPLETE;
#endif
    poll_at(250, MK_HUD_POLL_SENT, "KT");
    check_modify();
    poll_at(300, MK_HUD_POLL_IDLE, "K");
#ifdef TEST_API
    assert(mk_hud_update_battery(0.5f, NAN, 20.0f) == 0);  // failed numeric setter
    assert(mk_hud_update_battery(0.9f, 8.0f, 20.0f) == 1);
#else
    SetCharge(0.9f);
#endif
    result = SHORT_WRITE;
    poll_at(350, MK_HUD_POLL_FAULT, "KT");
    poll_at(400, MK_HUD_POLL_FAULT, "");  // no automatic retry of partial acceptance
    online = 0;
    poll_at(450, MK_HUD_POLL_IDLE, "");
    online = 1;
    result = ZERO_WRITE;
    poll_at(500, MK_HUD_POLL_FAULT, "ST");
    online = 0;
    poll_at(550, MK_HUD_POLL_IDLE, "");
#if defined(TEST_FRAME) && !defined(TEST_API) && !defined(TEST_CONTEXT) && !defined(TEST_BOOL)
    online = 1;
    result = NEGATIVE_WRITE;
    poll_at(600, MK_HUD_POLL_FAULT, "ST");
    online = 0;
    poll_at(650, MK_HUD_POLL_IDLE, "");
#endif
    online = 1;
    result = COMPLETE;
    poll_at(700, MK_HUD_POLL_SENT, "ST");
    poll_at(750, MK_HUD_POLL_SENT, "TR");
    return 0;
}
