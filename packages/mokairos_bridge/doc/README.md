# mokairos_bridge

本包为桌面与 Web 提供统一的异步 Rust 桥接入口。M0 的 `probeBridgeInt64()` 使用 FRB 提供的整数列表往返 `2^53 + 1`，可在加载 Rust 动态库或 WASM 模块之前运行。生成绑定与 Rust 函数调用属于后续里程碑。

| 任务 | 入口 |
| --- | --- |
| 从主应用引用异步门面 | [公开入口](../lib/mokairos_bridge.dart) |
| 查看根 smoke 可复用的断言 | [包级测试](../test/mokairos_bridge_test.dart) |
| 查阅桌面文件与 Web 字节流边界 | [项目架构](../../../doc/architecture.md) |
