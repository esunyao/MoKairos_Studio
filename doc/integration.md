# 整车接入问题索引

[头文件和命名](#怎么确定名字) · [参数与连线](#电量如何逐参数接线) · [回调与所有权](#非全局实例怎么交给公开-api) · [已有对象](#已有对象怎么声明) · [发送语义](#一次发送怎么算成功) · [钩子与锁](#什么时候调用钩子和锁) · [目录与链接](#哪些文件需要编译) · [新版整车例](#新版整车接入例)

## 怎么确定名字

| 页面标签 | profile.toml | `mk_hud` 示例 | 由谁使用 |
| --- | --- | --- | --- |
| 生成符号前缀 | `prefix` | `include/mk_hud.h`、`mk_hud_init`、`MK_HUD_TX_BUSY` | 宿主包含公开头，不改外部类和实例名 |
| C++ 包装 | `cpp_wrapper = true` | `include/mk_hud.hpp`、`mokairos::mk_hud::Init`、`Poll` | 可选便捷接口，业务入口仍可用 C 函数 |
| 画面筛选、起始画面 | `frames`、`start_frame` | `MK_HUD_FRAME_BATTLE`、`mk_hud_select_frame(...)` | 空范围导出全部；未指定起点时优先范围内活动画面，否则取首个 |
| 入口 | `api_entry.params.name = "update_battery"` | `int mk_hud_update_battery(float pct, float gain, float offset)` | 业务传比例、增益、偏移；返回各目标是否都成功，不代表已发出 |
| 图元字段 | `graphic_sink.params` 中的 `frameId`、`graphicId`、`field` | `f_battle` / `bar` / `percent` | 图元来源注释、`MK_HUD_G_…` 枚举见实际头文件，字段由接线指定 |

前缀匹配 `^[a-z][a-z0-9_]{0,23}$`，不要用 `ui_` 开头或 `ui`、`crc`、`protocol`、`frame`、`referee`。不同 UI 在同一固件中使用不同前缀。入口名不要重复、使用 C/C++ 关键字或占用 `init`、`poll` 等公有名；不要在两个 `.c` 文件里定义同一个外链函数。

画面名、图元显示名供人阅读。图元用 `varKey`（未填时 `figureName`）关联可读目标，例如 `battery.bar.percent`；最后一段是字段。新图按 ID 找对象，重命名不等于换目标，删除或筛出范围后要重选。枚举后缀取大写 ASCII 字母和数字，分隔符合并为 `_`，数字起始加 `N_`，纯中文等无可用字符时用 `ITEM_` 加稳定 ID 的短哈希。重名追加短哈希，仍冲突再加序号。不要手算或把两个同名条目当成同一图元：对照公开头枚举行的来源注释。

## 电量如何逐参数接线

[实测图定义](../crates/mokairos-codegen/tests/host_compile.rs) 中，电量条从 x=700 到 x=1100，`battery.pct` 虽沿用该变量名，显示的是电压。业务逻辑放在 [logic/power.c 的内容](../crates/mokairos-codegen/tests/host/power.c) 和 [logic/power.h 的内容](../crates/mokairos-codegen/tests/host/power.h)，不是节点属性：

```c
#include "mk_hud.h"

float scaled(float raw, float gain, float offset) {
    return raw * gain + offset;
}

mk_hud_color_t battery_color(float voltage) {
    return voltage < 23.0f ? MK_HUD_COLOR_PINK : MK_HUD_COLOR_GREEN;
}
```

| 被调用方输入 | 公开 API 来源 | 映射已有库来源 | 含义 |
| --- | --- | --- | --- |
| `value.raw` | `entry.pct` | `charge.out`，读 `::vehicle::battery.pct` | 0～1 比例，本例 0.25 |
| `value.gain` | `entry.gain` | 常量 8.0 | 满量程增量，V |
| `value.offset` | `entry.offset` | 常量 20.0 | 零点，V |
| `battery.bar.percent` | `entry.pct` | `charge.out` | 取原比例，终点 x=800 |
| `battery.pct.value`、`shade.voltage` | `scaled` 的 `value.out` | `battery.sample` 的 `value.out` | 22.000 V；同一个调用节点只算一次 |
| `battery.bar.color` | `shade.out` | `shade.out` | `battery_color` 返回 `MK_HUD_COLOR_PINK` |

在「参数名 / 类型 / 来源 / 绑定状态」中选来源等价于连一根线。换源替换这一根；清空即断线，缺参可以保存草稿，不能直出。可先接 `offset` 再接 `raw` 和 `gain`：`flows.power.edges` 记录 `from = "entry.pct"`、`to = "value.raw"` 这样的命名关系，调用按签名数组的次序展开。表单重排不改名称，显式改名同步引用；源码改名或变型后重新检查接线。一个非空 API 图一个入口，可以扇出到多个目标，不跨入口取值。旧 `[[api]]` / `[[bind]]` 在「直接绑定」修改原项，不再建第二份图。

| 端口 | 画布颜色 | C 边界 | 说明 |
| --- | --- | --- | --- |
| `int32` | 天蓝 | `int32_t` | 唯一允许的跨型连线是 `int32 → float` |
| `float` | 绿色 | `float` | 比例不是 0～100 的整数百分数 |
| `bool` | 琥珀 | `int` | C 函数也可声明 `bool` / `_Bool`，C++ 方法按布尔值传参 |
| `color` | 紫色 | `mk_hud_color_t` | 端口色只区分类型，不是裁判系统图元色 |
| `text` | 粉色 | `const char*` | 字符串至少保持到本次消费结束；按 UTF-8 / UTF-16LE 和 30 字节预算检查 |

函数节点由文件路径和函数名共同定位，例如 `kind="code_fn"`、`ref="scaled"`、`params={file="logic/power.c"}`。自动列出独立 `.c` 中可识别的非静态顶层定义。头文件只放声明；C++、复合类型和重载歧义请在宿主头中声明明确的适配函数。`session_state` 可取 `robot_id`、`is_ready`。变换、分支和有状态计算写源码。

## 非全局实例怎么交给公开 API

下例是 C++ 宿主对一个长期存活的协议实例的适配。`start` 借用引用，不要求全局对象。`Protocol` 需提供 `Transmit(cmd,data,len)`、`RobotId()` 和 `IsOnline()`；此例假设其返回整帧字节数。若固件从另一个对象读 ID，可让 `ctx` 指向持有这两个**引用**的宿主上下文，或像[真实任务](../crates/mokairos-codegen/tests/vehicle/main.cpp)一样由 `robot_id` 回调读取协议状态。

```cpp
#include "mk_hud.h"

template<class Protocol>
bool start(Protocol& link) {
    mk_hud_port_t port{};
    port.ctx = &link;
    port.robot_id = [](void* ctx) -> uint16_t {
        return static_cast<Protocol*>(ctx)->RobotId();
    };
    port.online = [](void* ctx) -> int {
        return static_cast<Protocol*>(ctx)->IsOnline();
    };
    port.send = [](void* ctx, uint16_t cmd, const uint8_t* data, size_t len) {
        const auto n = static_cast<Protocol*>(ctx)->Transmit(cmd, data, len);
        return n == len + 9 ? MK_HUD_TX_ACCEPTED : MK_HUD_TX_FAULT;
    };
    return mk_hud_init(&port) != 0;
}

mk_hud_poll_t tick(uint32_t now_ms) {
    if (!mk_hud_update_battery(0.25f, 8.0f, 20.0f)) return MK_HUD_POLL_FAULT;
    return mk_hud_poll(now_ms);
}
```

初始化只复制回调表，不复制 `ctx` 所指对象；它必须活过最后一次回调。`robot_id` 和所选的 `send` / `write` 不能为空，否则初始化返回 0。`online` 可空（默认 ID 非零），`port_ready` 可空（默认就绪）。整帧时改填 `mk_hud_tx_t (*write)(void*, const uint8_t*, size_t)`。**两种通道的缓冲区都只在回调期间有效**：异步发送必须在返回前把字节交给自有队列，不要让 DMA 继续引用栈内存。

## 已有对象怎么声明

宿主自备 `vehicle_ui.hpp`，声明实例或指针，恰好一个源文件定义它们，并在 UI 初始化前完成设备初始化。`include` 填引号内的相对路径，不写 `#include`。优先用头文件；`decl` 仅用于可见的 `extern` 声明或函数原型。生成器不扫描工程，也不创建协议、串口或业务对象。

```toml
schema = 2
mode = "mapping"
prefix = "mk_hud"
libraries = []

[[symbols]]
id = "charge"
label = "电量"
type = "float"
ref = { lang="cpp", include="vehicle_ui.hpp", expr="::vehicle::battery.pct" }

[[symbols]]
id = "reading"
label = "电压"
type = "float"
ref = { lang="cpp", include="vehicle_ui.hpp", call={callee="::vehicle::battery.sample", args=[{name="raw",type="float"},{name="gain",type="float"},{name="offset",type="float"}]} }

[transport]
kind = "payload"
send = {lang="cpp", include="vehicle_ui.hpp", call={callee="::vehicle::link->Transmit", args=[{name="cmd",type="uint16_t",source="cmd_id"},{name="payload",type="const void*",source="data"},{name="length",type="size_t",source="len"}], result="payload_plus_9"}}

[runtime]
min_interval_ms = 34
robot_id = {lang="cpp", include="vehicle_ui.hpp", expr="::vehicle::protocol.robot_status.robot_id"}
online = {lang="cpp", include="vehicle_ui.hpp", call={callee="::vehicle::link->IsOnline", args=[]}}
```

上面只声明调用，不替你创建业务图。按前表接 `symbol_source` 的 `symbol:charge` 和 `external_fn` 的 `symbol:reading`。业务函数的 `type` 是返回值，实参来源在图中；发送与运行时的实参来源只写在 `args[].source`，不要把发送接进业务图。宿主调用 `if (!mk_hud_init()) return;`，任务中调用 `mk_hud_poll(now_ms)`。只需静态画面时不建图。

函数名不填括号；对象成员用 `.`，指针用 `->`，C++ 全限定名可用 `::`，C 不可用。普通值、零参访问或高级表达式可沿用；自由表达式不自动拆成端口，切到结构化调用需重填，不与 `send_ok` 混用。额外实参可用同语言相容值 `symbol:<id>`、按类型编码的 `literal:<值>`，或仅在 `void*` 参数上用 `context:<已声明指针路径>`、`null`。

## 一次发送怎么算成功

- 载荷 `send`：`cmd_id:uint16_t` 为 `0x0301`，`data` 指向 6 字节交互头和内容，`len` 不含外帧。协议库负责帧头、序号、CRC8 和 CRC16。示例首包 `len=51`，协议函数应接受 60 字节。
- 整帧 `write`：`buf` 从 `0xA5` 开始，`len` 已包含全部外帧字节。UI 负责封帧，默认容量 128，至少 120 字节。可在映射中改用宿主的 `seq`、`crc8`、`crc16`；CRC 函数原地填写校验，接可写 `uint8_t*` 和长度，返回 `void`。共享串口须统一序号和发送仲裁，不要让两个独立计数器竞争。
- 发送指针可接 `const uint8_t*` 或 `const void*`；长度是字节，接 `size_t` 或 `uint32_t`。运行时与序号没有帧参数。按宿主签名排序，每个必需来源恰好一次。例如 `WriteRefereeUart(ctx,buf,len)` 依次接 `context:uart_ctx`、`buf`、`len`。

| `call.result` | 业务契约 |
| --- | --- |
| `bytes` | 返回值恰等于 `len` |
| `payload_plus_9` | 仅载荷，返回值恰等于 `len + 9` |
| `bool` | 真接受、假故障 |
| `tx` | 直接返回 `mk_hud_tx_t`，由适配函数明确区分接受、忙和故障 |

计数只读取一次；负值、零、短写都进故障，不能把部分写入当成忙而重发。尚未接受任何字节时可用 `port_ready` 或 `MK_HUD_TX_BUSY` 退避，保留待发更新。故障后应检查链路，离线再上线会开始新会话。ID=3、间隔 34 ms、画面有后续包的示例中，100/120/150 ms 依次为 `SENT`、`DEFERRED`、`SENT`；没有修改时也可能返回 `IDLE`。

## 什么时候调用钩子和锁

`now_ms` 是毫秒计数。映射 `runtime.now_ms` 后可调用 `mk_hud_poll_auto()`，等价于读时钟再 `poll`。`lock` / `unlock` 必须成对、返回 `void`：一次包围每轮状态读取（ID、在线、就绪），另一次包围 ACTIVE 中有业务内容的 `__sync`（直接绑定与业务图）。时钟、发送、CRC、序号和业务钩子不在这两段锁内。宿主仍应串行调用 UI，锁不保证整个运行时多线程安全。

`custom_hooks = true` 时必须链接以下三个函数。表中 `<p>` 换成实际前缀。

| 签名 | 触发点 |
| --- | --- |
| `void <p>_custom_on_session_start(void)` | 上线进入 ADDING 后、首包前，早于本轮节流与就绪判断 |
| `void <p>_custom_on_frame_ready(<p>_frame_t frame)` | 当前画面所有 Add 包都已接受，或空画面进入 ACTIVE |
| `void <p>_custom_on_tick(uint32_t now_ms)` | 通过在线、节流、端口就绪和切帧判断后，ACTIVE 的 `__sync` 之后、本次发送尝试之前；不是每次 `poll` 都执行 |

`custom/mk_hud_custom.c` 的最小计数例（[CMake 验证工程](../crates/mokairos-codegen/tests/cmake_e2e.rs) 会编译它，并在重生成后核对原文）：

```c
#include "mk_hud.h"
int session_count;
void mk_hud_custom_on_session_start(void) { ++session_count; }
void mk_hud_custom_on_frame_ready(mk_hud_frame_t frame) { (void)frame; }
void mk_hud_custom_on_tick(uint32_t now_ms) { (void)now_ms; }
```

## 哪些文件需要编译

桌面端选的是交付根。`generated/` 可被整体刷新并删除清单外文件；同级 `custom/` 只在勾选时首次创建骨架，已有文件不覆盖。不开骨架不等于关闭钩子。CLI 的 `--out` 本身就是专属生成目录，不要传固件根。

- `include/` 是公共接口；`src/core/` 放布局与运行时，`src/integration/` 放调用层及按需生成的 C++ 桥；`code/` 保留原始相对路径。加入 `include`、`code` 两个包含目录，清单中的 `.c` 和 `.cpp` 分别编译一次，再编译宿主直接维护的钩子。用到公开类型的手写文件显式包含 `mk_hud.h`。不要同时手动加源和用 CMake 模块挂载同一份 UI。
- 布局是 `const` 表，Flash 落点由链接脚本决定。RAM 中有图元和文本工作副本、变化标记、会话与节流状态；没有整车对象镜像、Flash 写入器或自动扫描的依赖库。
- `include` 解决声明可见性；`libraries = ["Board::Telemetry"]` 只填固件还缺的已有 CMake target，按顺序去重。先定义目标，再复制导出的片段并替换 `<YOUR_FIRMWARE_TARGET>`。已链接时留空。直出需在固件中自行提供相同依赖，不下载或复制库。详见 [CMake 配置](cmake.md)。
- 业务代码改在「纯代码与基底」或上游库。模板优先级：外部 `BASE_LIB` > `.mkui` 内覆写 > 内置。改模板要自行对照新路径和接口。旧图无法安全迁移时，可只读查看和保存原稿；确认重新配置才换掉配置及图，保留设计、手写文件和覆写。

## 新版整车接入例

仅针对 `UICRM-Embedded` 提交 `8001fdbd2e4436890bfbc336e71e8c821172ddb4`。**[vehicle_ui.hpp](../crates/mokairos-codegen/tests/vehicle/vehicle_ui.hpp) 由宿主自备**，`vehicle::link`、`vehicle::uart` 和 `vehicle::protocol` 都是示例宿主声明的名字，不是库提供的全局变量。

[完整任务代码](../crates/mokairos-codegen/tests/vehicle/main.cpp) 在 `RM_RTOS_Init` 初始化 `bsp::UART(&huart6)` 并设置 `SetupRx(300)`、`SetupTx(300)`。协议目标另持有 `referee::v2027::Protocol` 和 `referee::Referee`；API 通过 `ctx` 借用协议实例。映射载荷用上文 `::vehicle::link->Transmit` 三参形式；该版本自行 Encode、递增序号并写 UART，返回接受的整帧字节数，不用单参重载。整帧目标只接 `::vehicle::uart->Write(buf,len)`，`result="bytes"`，ID 来自宿主 `::vehicle::RobotId()`。`uicrm_add_arm_executable` 已链接板级通信目标，`libraries` 留空。

该例验证编译和链接的接入边界；不代表已在实车接收数据或在客户端显示。请在目标板继续核对任务周期、端口仲裁、链路状态与实际显示。
