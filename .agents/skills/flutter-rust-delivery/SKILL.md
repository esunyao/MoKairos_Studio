---
name: flutter-rust-delivery
description: MoKairos Studio Flutter + Rust (FRB v2) 跨四端分层架构、依赖边界、自检与人工中转 Codex 交付规范。所有编码里程碑任务必须遵守。
---

# Flutter + Rust 跨四端开发与交付规范

## 1. 目录与单向依赖铁律

- 唯一允许的依赖方向：`lib/main.dart` → `lib/app/` → `lib/features/` → `lib/core/` → `packages/*`。
- `packages/mokairos_protocol` 为纯 Dart 包（零 `flutter` / `riverpod` 依赖）。
- `lib/features/<feature_a>` **严禁**直接导入 `lib/features/<feature_b>`，跨业务通信统一经 `lib/core/` 状态与协调器完成。
- 目标平台限定 **Windows / Linux / macOS / Web**，禁止新增任何 Android / iOS 专属插件或代码分支。

## 2. Rust + `flutter_rust_bridge` v2 四端对称性

- `rust/crates/mokairos-codegen` 必须保持 `mokairos-ui` CLI 与原有全部单测/C11/C++20/CMake 端到端测试 100% 兼容不退化。
- 所有需要供 Web 端使用的归档/快照/代码生成功能，必须在 Rust 侧提供**纯内存字节流（`&[u8]` / `Vec<u8>`）API**，不得在 Web 分支触碰 `std::fs`。
- `packages/mokairos_bridge` 统一对外暴露与平台无关的异步门面接口，内部用 Dart 条件导出（`dart.library.js_interop` / `dart.library.io`）隔离桌面路径 IO 与 Web 字节流下载/读取。
- 严禁破坏 `.mkui`（ZIP + MessagePack）二进制格式与安全红线：解包必须校验防 Zip Slip（拒绝 `..`、盘符、前导 `/`），单条目上限 50 MB，`codegen/*` 单条目上限 1 MB，桌面写入必须先写同目录临时文件再原子替换。

## 3. 封装库与重依赖约束

- 优先采用成熟封装库并在 `doc/library.md` 登记锁定版本；禁止擅自升级无关锁定依赖，禁止引入 `ScreenUtil` 式全局缩放或关闭系统文字缩放。
- 所有需要访问外部仓库（`MoKairos_Studio_React`、`DietClient`、`FlClash`、`RM-UI-Designer1`、`UICRM-Embedded`）的操作必须为**严格只读**。

## 4. Codex 任务交付与自检底线

- 仅修改当前任务书白名单内文件；严禁建 Git worktree、严禁切分支、严禁擅自执行 Git commit/push（提交与审计由项目经理验收后统一执行）。
- 交付前必须真实运行任务书要求的格式化、静态分析、单元测试与构建命令，并如实报告通过/失败/跳过项，不得虚报通过。
