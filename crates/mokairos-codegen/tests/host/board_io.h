#pragma once
#include "mk_hud.h"

#ifdef __cplusplus
extern "C" {
#endif

uint32_t ClockMs(void);
int PortReady(void);
int IsConnected(void);
void BoardLock(void);
void BoardUnlock(void);
extern void* uart_ctx;
mk_hud_tx_t WriteRefereeUart(void* context, const uint8_t* buf, size_t len);
void AppendHeaderCrc(uint8_t* buf, size_t len);
void AppendFrameCrc(uint32_t len, uint8_t* buf);
uint8_t NextSequence(void);

/* Shared instrumentation for the C session, C hooks and C++ vehicle. */
typedef enum { COMPLETE, BUSY, SHORT_WRITE, ZERO_WRITE, NEGATIVE_WRITE } write_result_t;
extern write_result_t result;
extern unsigned samples;
void Record(char event);
void CapturePayload(uint16_t cmd, const void* data, size_t len);
void CaptureFrame(const uint8_t* buf, size_t len);
mk_hud_tx_t TxResult(void);
void StartHud(void);
void SetRobotId(uint16_t id);
void SetCharge(float pct);
mk_hud_poll_t FirstPoll(void);

#ifdef __cplusplus
}
#endif
