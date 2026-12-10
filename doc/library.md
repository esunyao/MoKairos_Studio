# 封装库选型与版本边界

本文件登记 MoKairos Studio（Flutter + Rust）采用的核心封装库、封装边界与四端降级约定。实际解析版本以仓库根 [pubspec.lock](../pubspec.lock) 与 [Cargo.lock](../Cargo.lock) 为准；SDK 由维护者自行管理，严禁脚本自动下载、替换或降级。

## 1. 运行环境实测基线（2026-12-10）

- **Flutter / Dart**：Flutter `3.50.2` (stable) / Dart `3.14.2`（支持 Dart Pub Workspaces）
- **Rust 工具链**：`rustc 1.100.0` / `cargo 1.100.0`
- **跨端桥接工具**：`flutter_rust_bridge_codegen 2.13.0` · `wasm-pack 0.15.1`（M0 校验 `wasm32-unknown-unknown` target）

## 2. Dart / Flutter 封装库规划与 M0 兼容闸门

> **M0 闸门规则**：标注「待 M0 实测锁定」的候选库须在 M0 完成 Flutter `3.50.2` + Windows + Web 编译冒烟并回填精确锁定版本；若存在不可绕过冲突，必须先上报维护者决策是否切换备选方案。

| 能力 | 首选封装库 | 备选 / 降级方案 | 封装位置与边界 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| **状态管理** | `flutter_riverpod` | — | 仅限 `lib/core/` 与 `lib/features/`；严禁进入 `packages/mokairos_ui` 与 `packages/mokairos_protocol` | 待 M0 实测锁定 |
| **路由** | `go_router` | 轻量状态视图切换 | `lib/app/router` | 待 M0 实测锁定 |
| **Rust 跨四端桥接** | `flutter_rust_bridge` v2 (`2.13.x`) | — | `packages/mokairos_bridge` 统一门面（桌面 FFI + Web WASM） | 待 M0 实测锁定 |
| **跨四端文件对话** | `file_selector`（官方插件） | — | `lib/core/files/` 薄封装，覆盖 Win/Linux/macOS/Web | 待 M0 实测锁定 |
| **桌面窗口控制** | `window_manager` | 后续按需自研原生窗口插件 | `lib/app/window/`，Web 端条件导出空实现（零自研 C++） | 待 M0 实测锁定 |
| **偏好存储** | `shared_preferences` | — | `lib/core/storage/`，仅存主题、玻璃档位、作者署名等非敏感偏好 | 待 M0 实测锁定 |
| **DAG 节点编辑器** | `vyuh_node_flow` | `node_program_editor` / `graph_flow` | `lib/features/codegen/` 内部封装，不扩散第三方类型 | 待 M0 实测锁定 |
| **代码编辑器** | `re_editor` + `re_highlight` | `flutter_code_editor` | `packages/mokairos_ui` 或 `codegen/` 薄封装，支持 C/C++/TOML/CMake 与四端（含 Web） | 待 M0 实测锁定 |
| **矢量图标** | `lucide_icons_flutter` | `phosphor_flutter`（const `IconData` 封装） | `packages/mokairos_ui` 统一图标入口，须兼容 Flutter 3.47+ `IconData final` 限制 | 待 M0 实测锁定 |
| **液态玻璃** | 仓内自研 `shaders/liquid_glass.frag` + `LiquidGlassHost` | `_frostFrom` 磨砂自动回退 | `packages/mokairos_ui`，**零第三方玻璃库** | M3 落地 |
| **工具基础库** | `uuid`、`path`、`collection` | — | 共享包及 `lib/core/` | 待 M0 实测锁定 |

## 3. Rust Workspace 核心依赖（M1 迁移自 `mokairos-codegen`）

- 归档与序列化：`serde`、`serde_json`、`rmp-serde`、`toml`、`zip`（仅 `deflate`，无原生 C 依赖以兼容 `wasm32`）
- 模板与协议：`minijinja`、`sha2`、`hex`、`chrono`、`uuid`、`thiserror`
- CLI（仅原生目标编译）：`clap`（WASM 目标通过 feature 门控剥离）
- 桥接：`flutter_rust_bridge` (Rust crate `2.13.x`)

相关文档：[系统架构](architecture.md) · [视觉与玻璃规范](ui-spec.md) · [返回总纲](README.md)
