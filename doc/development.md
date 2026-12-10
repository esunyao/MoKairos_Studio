# 开发、公共复用组件与验证规范

## 1. 常用开发与验证命令

默认在仓库根目录运行（按里程碑阶段逐步启用对应命令）：

```powershell
# Dart / Flutter
flutter pub get
dart format --output=none --set-exit-if-changed lib packages test
flutter analyze
dart test packages/mokairos_protocol/test
flutter test

# Rust & FRB v2（M1 起启用）
cargo test --workspace
cargo clippy --workspace --all-targets
flutter_rust_bridge_codegen generate
flutter_rust_bridge_codegen build-web

# 四端实机构建（本机 Windows 可直接验证 Windows 与 Web）
flutter build windows --debug
flutter build web
```

*(Linux 与 macOS 若当前宿主机不可直接编译，须在审计报告「未验证项」中明确标注，不得虚报通过。)*

## 2. 公共复用组件清单（避免重复造轮子）

各业务 `feature` 必须复用以下公共基础设施（自 M3/M4 逐步落盘）：

| 能力 | 公共模块路径 | 使用约束 |
| :--- | :--- | :--- |
| **液态玻璃引擎** | `packages/mokairos_ui` (`LiquidGlassHost` / `LiquidGlass`) | 全应用单一根 `LiquidGlassHost`；浮层统一经 `LiquidGlass` + `LiquidGlassScope` |
| **表面层级** | `packages/mokairos_ui` (`SurfaceLevel` / `SurfaceScope`) | 禁止在调用处硬编码背景 HEX；自动读取 `context.raisedSurfaceLevel` |
| **弹簧玻璃菜单** | `packages/mokairos_ui` (`MkPopupRoute` / `MkContextMenuRegion`) | 替代系统默认弹出与右键菜单，自动防溢出与二级子菜单展开 |
| **全局 Toast 通知** | `packages/mokairos_ui` (`MkToast`) | 统一成功/信息/警告/错误反馈，带悬停暂停与倒计时条 |
| **未保存离开守卫** | `lib/core/unsaved_guard/` + `MkUnsavedChangesDialog` | 返回大厅、新建/打开替换工程、桌面关闭窗口与 Web `beforeunload` 统一拦截 |
| **协议专用控件** | `packages/mokairos_ui` (`ProtocolColorPicker` / `LayerChipBar` / `TeamToggle`) | 严格锁死 9 色常量与 L0–L9 图层过滤 |
| **跨四端后端门面** | `packages/mokairos_bridge` | 统一屏蔽桌面文件路径与 Web 字节流差异 |

## 3. 编码与质量红线

- Dart 统一 UTF-8 无 BOM、`dart format` 零差异、`flutter analyze` 零警告/错误，核心文件与公开类/函数保留简洁中文注释。
- Rust 遵守 `rustfmt`、`clippy` 与 `snake_case`，错误统一通过结构化 `AppError` 透传至 Dart。
- 严禁修改外部只读参考仓（`MoKairos_Studio_React`、`DietClient`、`FlClash`、`RM-UI-Designer1`、`UICRM-Embedded`）。

约束技能：[flutter-rust-delivery](../.agents/skills/flutter-rust-delivery/SKILL.md) · [返回总纲](README.md)
