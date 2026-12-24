# 从 HUD 设计到第一个头文件

在工程中打开「代码生成」。先决定谁调用谁，再决定哪一层封帧。两项互不绑定。

| 配置向导 | 业务数据怎么进 UI | 宿主任务怎么调 |
| --- | --- | --- |
| 公开 API（默认） | 业务主动传参，传入回调表和借用的 `ctx` | `mk_hud_init(&port)` 一次；数据变化时调用自己创建的入口；周期调 `mk_hud_poll(now_ms)` |
| 映射已有库 | UI 在有效节拍读取宿主已声明的值或调用函数 | 配好发送和机器人 ID 后，`mk_hud_init()` 一次，再周期调 `mk_hud_poll(now_ms)` |

- **已有协议库接收载荷**：交 `0x0301`、含交互头的载荷及字节数。协议库负责外帧。
- **已有串口接收整帧**：UI 完成外帧，UART 只写字节。不要再送给会封帧的协议函数。

## 用三根线接一个电压读数

1. **配置向导**：选公开 API，前缀填 `mk_hud`。只用静态画面可以跳过业务图。API 的 `robot_id` 和当前通道的 `send` 或 `write` 必填；`ctx` 指向的实例由宿主保持存活。
2. **纯代码与基底**：新建 `logic/power.c`，写 `float scaled(float raw, float gain, float offset) { return raw * gain + offset; }`。保存并同步只刷新工程内的函数目录，另存工程才写盘。
3. **节点编排**：添加入口 `update_battery`，依次声明三个 `float` 参数 `pct`、`gain`、`offset`。添加 `scaled`，让 `raw ← pct`、`gain ← gain`、`offset ← offset`，把 `out` 接到浮点图元的 `value`。也可在向导逐行选来源。现在 `mk_hud_update_battery(0.25f, 8.0f, 20.0f)` 给出 `22.000`。入口不是预置函数，名称以头文件为准。
4. **打包与导出**：先看 `include/mk_hud.h` 的真实签名和枚举。按诊断补齐参数，再保存 `.mkui`、导出 CMake 模块或直接导出源码。桌面端预览的是交付原文；浏览器只做预检。配置检查通过后仍须在目标工程编译。

[逐参数接入、命名、钩子与已验证实例](integration.md) · [CMake 接入](cmake.md) · [归档与旧稿](mkui-format.md) · [返回总纲](README.md)
