# MoKairos Studio

面向 RoboMaster UI 设计者与整车固件维护者的跨平台工程工具（**Flutter + Rust** 架构），仅适配 **Windows / Linux / macOS / Web** 四个桌面与 Web 端（不支持移动终端），打通 **1920×1080 协议可视化设计 → `.mkui` 归档与内置版本控制 → HUD 模拟验证 → 通用 C/C++ 代码生成与 `MoKairosUI.cmake` 整车接入**全链路。

## 迁移与功能状态

| 里程碑 | 范围 | 当前状态 |
| :--- | :--- | :--- |
| **M0** | 仓库治理、多级文档、Dart Workspace、工具链与封装库兼容验证 | 🚧 进行中 |
| **M1** | Rust 核心引擎迁移（`mokairos-codegen` / `mokairos-core` / `mokairos-frb`）与桌面 FFI / Web WASM 打通 | ⏳ 规划中 |
| **M2** | 纯 Dart 2027 协议领域引擎（`packages/mokairos_protocol`）与单测 | ⏳ 规划中 |
| **M3** | MoKairos 设计系统（`packages/mokairos_ui`：自研 GLSL 液态玻璃、SurfaceLevel 与弹簧菜单） | ⏳ 规划中 |
| **M4** | 应用外壳、Riverpod 状态管理、工程大厅（Launchpad）与 `.mkui` 版本抽屉 | ⏳ 规划中 |
| **M5** | 1920×1080 协议级画布编辑器与 HUD 本地模拟器 | ⏳ 规划中 |
| **M6** | 代码生成与 CMake 工作台（Wizard / Flow / Code / Export）及终审发布 | ⏳ 规划中 |

## 文档导航

- 公开总纲：[doc/README.md](doc/README.md)
- 系统架构：[doc/architecture.md](doc/architecture.md)
- 2027 串口 UI 协议约束：[doc/protocol.md](doc/protocol.md)
- `.mkui` 归档格式：[doc/mkui-format.md](doc/mkui-format.md)
- 视觉与液态玻璃规范：[doc/ui-spec.md](doc/ui-spec.md)
- 封装库与版本锁定：[doc/library.md](doc/library.md)
- AI 协作总规范：[AGENTS.md](AGENTS.md)

## 基础开发与验证命令

```bash
flutter pub get
dart format --output=none --set-exit-if-changed lib packages test
flutter analyze
flutter test
cargo test --workspace
flutter build windows --debug
flutter build web
```

*(具体环境与里程碑执行记录参见 [doc/development.md](doc/development.md)。)*
