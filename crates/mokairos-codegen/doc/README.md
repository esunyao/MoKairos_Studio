# `mokairos-codegen` 共享代码生成核心库与 CLI

`crates/mokairos-codegen` 是 MoKairos Studio 的纯 Rust 核心库与独立 CLI（可执行名 `mokairos-ui`），与 `src-tauri` 同属仓库根 Cargo Workspace，确保**桌面端预览/直出**与 **CMake 命令行生成**运行同一份逻辑。

## 模块划分

- `model/` & `archive/` & `protocol/`：`.mkui`（ZIP + MessagePack）安全读写（含 `codegen/*` 扩展条目）、2027 协议 CRC8/CRC16、图元 15B 静态编码与预检。
- `profile/` & `profiles/`：v2 调用签名、命名参数、v1 安全迁移、`generic-c` 与 `generic-mapping` 两种架构。
- `codefile/`：手写源码的相对路径校验与 `.c` 外链函数签名提取；节点只引用函数，不改写源码。
- `flow/`：DAG 拓扑校验、强类型端口推断与 `mapping` / `api` 代码合成。
- `generate/` & `templates/official/`：三层基底模板合并、`generated/` 原子增量同步与 `custom/` 防覆盖骨架。
- `cmake_export.rs` & `templates/cmake/MoKairosUI.cmake.j2` & `bin/mokairos-ui.rs`：CMake 3.10+ 模块导出与 `generate` / `scaffold` / `list-outputs` / `check` / `export-cmake` 子命令。

## 测试矩阵

- `cargo test -p mokairos-codegen --test host_compile`：C11/C++20 宿主调用与双通道收发；`--test cmake_e2e`：CLI、依赖与增量交付。真实板级链接需另行显式运行忽略的 `vehicle_arm_integration`，见[接入详解](../../../doc/integration.md)。

相关文档：[通用代码生成架构](../../../doc/codegen.md) · [CMake 接入规范](../../../doc/cmake.md)
