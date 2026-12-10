# 系统架构与目录树

MoKairos Studio 采用 **Flutter 3.50（Dart Pub Workspace）+ Rust（Cargo Workspace + `flutter_rust_bridge` v2）** 跨四端架构，严格执行**页面展示与业务逻辑分离**、**桌面外壳与 1920×1080 协议画布双空间隔离**以及**单向依赖流**。

## 1. 总体分层与数据流

```mermaid
flowchart TB
    subgraph FlutterApp["Flutter 主应用 (lib/)"]
        Main["main.dart"] --> App["app/ 外壳 · LiquidGlassHost · 44px顶栏 · 路由 · 窗口守卫"]
        App --> Features["features/ 业务页面\nlaunchpad | editor | simulator | codegen | version_control"]
        Features --> Core["core/ Riverpod 状态切片 · 四端文件/偏好 · 未保存守卫"]
    end

    subgraph Packages["Dart Pub Workspace 独立包 (packages/)"]
        UI["packages/mokairos_ui\n主题 · SurfaceLevel · GLSL液态玻璃 · 弹簧菜单 · 协议控件"]
        Proto["packages/mokairos_protocol\n纯Dart 2027协议引擎 · 几何 · 分包 · CRC · .rmui · Diff"]
        Bridge["packages/mokairos_bridge\nFRB v2 强类型绑定 · 桌面FFI / Web WASM 统一门面"]
    end

    subgraph Rust["Rust Workspace (rust/)"]
        Frb["crates/mokairos-frb\nFRB v2 导出 API (Desktop cdylib + Web wasm32)"]
        CoreRs["crates/mokairos-core\n.mkui 快照版本控制（路径 + 字节流双接口）"]
        Codegen["crates/mokairos-codegen\n归档 · 权威预检 · Profile · Codefile · Flow · MiniJinja · CMake"]
        Cli["mokairos-ui CLI\n供 CMake 整车工程直接调用"]
    end

    Features --> UI
    Features --> Proto
    Core --> Proto
    Core --> Bridge
    Bridge -->|"Desktop FFI / Web WASM"| Frb
    Frb --> CoreRs
    CoreRs --> Codegen
    Cli --> Codegen
```

## 2. 目标目录结构

```text
MoKairos_Studio/
├── AGENTS.md                        # L0 仓库唯一总规范
├── CLAUDE.md                        # 两行兼容入口
├── README.md                        # 仓库公开门面
├── pubspec.yaml                     # Dart Pub Workspace 根
├── Cargo.toml                       # Rust Workspace 根（M1 落盘）
├── flutter_rust_bridge.yaml         # FRB v2 配置（M1 落盘）
├── .agents/skills/                  # 项目专属约束技能
├── doc/                             # L1 公开总-分专题文档
├── doc-project/                     # 本地私有资料（.gitignore 忽略，不提交）
├── assets/                          # 官方参考底图与 JetBrainsMono 等宽字体
├── shaders/                         # 自研物理级 GLSL 液态玻璃着色器（M3 落盘）
├── packages/                        # L2 独立共享 Dart/Flutter 包
│   ├── mokairos_protocol/           # 纯 Dart 协议引擎（零 Flutter/Riverpod）
│   ├── mokairos_ui/                 # 设计系统、玻璃与菜单（零业务/Riverpod）
│   └── mokairos_bridge/             # FRB v2 绑定与四端门面
├── rust/crates/                     # L2 Rust 核心与桥接
│   ├── mokairos-codegen/            # 共享代码生成库与 mokairos-ui CLI
│   ├── mokairos-core/               # 版本快照与路径/内存双接口
│   └── mokairos-frb/                # FRB v2 导出层
├── lib/                             # L2 主应用（app / core / features）
├── tool/                            # 跨平台构建与验证脚本
├── test/                            # 组件、分层守卫与交互测试
└── windows/ linux/ macos/ web/      # 仅 4 个桌面与 Web 宿主
```

## 3. 依赖方向与隔离约束

1. **严格单向依赖**：`main` → `app` → `features` → `core` → `packages/*`。
2. **`features/*` 禁止横向导入**：工程大厅、编辑器、版本抽屉、模拟器、代码生成页互不直接引用，统一通过 `lib/core/` 状态与协调服务联动。
3. **共享包纯净性**：`mokairos_protocol` 不引入 Flutter / Riverpod；`mokairos_ui` 不引入 Riverpod 或任何业务模型，并通过自动化 `ui_layering_test` 守卫。
4. **桌面与 Web 对称隔离**：文件读写、窗口控制与 WASM/FFI 初始化差异全部收口在 `packages/mokairos_bridge` 与 `lib/core/` 的条件导出层，业务页面不分支判断底层原生句柄。

相关文档：[返回总纲](README.md) · [封装库与版本边界](library.md) · [视觉与玻璃规范](ui-spec.md)
