# MoKairos Studio 公开文档总纲

MoKairos Studio 是面向 RoboMaster UI 设计者与整车固件维护者的跨平台工具（基于 **Flutter + Rust**，仅适配 **Windows / Linux / macOS / Web** 四个桌面与 Web 终端），将 1920×1080 协议可视化 HUD 设计、`.mkui` 归档与内置版本控制、本地模拟验证及 `MoKairosUI.cmake` 整车接入流程连成闭环。

## 迁移与模块状态

| 模块 | 目标里程碑 | 当前状态 | 简要说明 |
| :--- | :---: | :---: | :--- |
| **治理基座、Workspace 与库兼容验证** | M0 | 🚧 进行中 | 根规范、多级文档、`.agents/skills/`、Dart Pub Workspace 与重型封装库实测闸门 |
| **Rust 核心与 FRB v2（FFI + WASM）** | M1 | ⏳ 规划中 | 复用并扩展 `mokairos-codegen`、`mokairos-core`（含字节流 API）与 `mokairos-frb` |
| **纯 Dart 2027 协议领域引擎** | M2 | ⏳ 规划中 | 8 类图元、9 色隔离、RM 坐标系、7/5/2/1 分包、CRC8/16、`.rmui` 与版本 Diff |
| **视觉设计系统与自研液态玻璃** | M3 | ⏳ 规划中 | FlClash 级 GLSL `liquid_glass.frag`、`SurfaceLevel`、弹簧玻璃菜单与协议控件 |
| **外壳、状态、工程大厅与版本抽屉** | M4 | ⏳ 规划中 | 44px 融合顶栏、Riverpod 7 切片、Launchpad、未保存守卫与 `.mkui` 快照版本控制 |
| **1920×1080 协议编辑器与 HUD 模拟器** | M5 | ⏳ 规划中 | `CustomPainter` 协议画布、多选对齐、右键菜单、快捷键与 `0x0301` 遥测模拟 |
| **通用代码生成与 CMake 工作台** | M6 | ⏳ 规划中 | Wizard 预设、DAG 节点图、代码/基底双向同步与 `.mkui`/`MoKairosUI.cmake` 导出 |

## 专题文档（总 → 分）

| 专题 | 内容范围 |
| :--- | :--- |
| [系统架构与目录树](architecture.md) | Flutter + Rust 四端架构、Dart/Cargo Workspace 分层与单向依赖约束 |
| [2027 串口 UI 协议约束](protocol.md) | 8 类图元、9 色只读常量、RM 坐标系换算、分包带宽预算与双色板隔离 |
| [`.mkui` 归档与版本格式](mkui-format.md) | ZIP + MessagePack 包布局、原子写入、防 Zip Slip、`codegen/*` 与 `.rmui` 兼容 |
| [通用代码生成与工作台](codegen.md) | 双模式/双通道、方案 1+3 隔离、3 套预设、DAG 节点图与代码双向同步 |
| [CMake 工具链接入规范](cmake.md) | `MoKairosUI.cmake`（CMake 3.10+）、SHA256 校验、离线缓存回退与增量构建 |
| [视觉系统、液态玻璃与菜单规格](ui-spec.md) | 双主题 Token、`SurfaceLevel` 阶梯、自研 GLSL 液态玻璃与物理弹簧菜单 |
| [封装库选型与版本边界](library.md) | pub.dev 依赖登记、M0 兼容闸门、第三方隔离封装与四端降级策略 |
| [开发、组件复用与验证](development.md) | 本地开发/构建命令、公共复用组件表与编码规范 |
| [文档分层与审计交接规范](governance.md) | L0/L1/L2 多级递推文档规范、PM ↔ Codex 协作契约与任务审计归档 |

## 模块与根级入口

| 层级 | 人类概览文档 | AI 导航入口 |
| :--- | :--- | :--- |
| **仓库级规范** | [仓库首页](../README.md) | [仓库总指南](../AGENTS.md) |
| **项目约束技能** | — | [protocol-canvas-rules](../.agents/skills/protocol-canvas-rules/SKILL.md) · [liquid-glass-ui](../.agents/skills/liquid-glass-ui/SKILL.md) · [flutter-rust-delivery](../.agents/skills/flutter-rust-delivery/SKILL.md) |
| **Flutter 主应用与共享包** | *M0/M1 建立后链接 `lib/doc/` 与 `packages/*/doc/`* | *随模块落地同步补齐* |
| **Rust 核心与 FRB 桥接** | *M1 建立后链接 `rust/doc/`* | *随模块落地同步补齐* |
