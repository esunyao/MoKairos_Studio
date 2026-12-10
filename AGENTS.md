# Repository Guidelines

## 项目总体阅读说明

> [!important]
>
> 1. 先了解整个项目背景、项目意图、项目意义、项目目的、研究背景与未来拓展性。
>
> 2. 必须秉持严谨态度，辩证地看待介绍文件；涉及行为、接口、配置和安全结论时以源码、配置、公开契约和测试证据为准。
>
> 3. 文档按位置各司其职，必须区分：
>    > [!note]
>    >
>    > `<模块>/doc/`：仓库公开的模块大体说明，供 AI 与一般读者快速建立认知，**不展开细节**。
>    >
>    > `<模块>/docp/`：全称 `doc-personal`，本地私有的子项目详细说明；AI **只读参考，不写入**。
>    >
>    > 根 `doc-project/`：特例，专门说明项目整体背景，本地私有，不提交。
>    >
>    > `doc-project/audit`：审计文件夹，最好是每次任务都有简短的审计文件，类似walkthrough。文件名最好是类似20260101+工作内容。支持多任务合并，单不宜按天时生成文件，不一定一次对话一个文件。
>    >
>    > 
>    
> 4. 缺少项目背景时，先阅读根 `doc-project/`；缺少模块细节时，再按需阅读对应 `docp/`。
>
> 5. `docp/` 可帮助快速理解设计，但不能替代对当前源码和配置的关键事实核验。
>
> 6. 模块接口、配置、数据结构、架构或行为发生变化时，同步更新受影响模块的 `doc/`。
>
> 7. 继续阅读本文件其余章节。

## 范围、平台边界与外部只读红线

- **唯一可写目录**：`E:\ProjectSpace\RobotMaster2026-2027\ProjectSpace\MoKairos_Studio`。
- **严格只读参考目录**：`MoKairos_Studio_React`、`DietClient`、`FlClash`、`RM-UI-Designer1`、`UICRM-Embedded` 及其他兄弟仓库。**严禁**在其中改动文件、安装依赖、创建 worktree 或执行任何 Git 写入操作。
- **目标平台**：仅适配 **Windows / Linux / macOS / Web** 四个桌面与 Web 终端，**永久不支持移动终端**（不创建 Android / iOS 目录、依赖或移动端适配分支）。
- **本文件保护规则**：「项目总体阅读说明」一节必须逐字保留，禁止删改或润色。

## 仓库结构与文档维护

先读[本地项目背景](doc-project/README.md)。新克隆直接读[公开文档总纲](doc/README.md)，再按任务沿各模块 `AGENTS.md` 进入对应公开说明、源码与测试。

文档采用**总-分多级递推结构**：
- 根 `AGENTS.md` 是仓库规范的唯一来源；下层 `AGENTS.md` 仅做任务导航与边界索引，不复制或发明第二套规则；
- 入口 `README.md` 只写总体定位、当前状态与下一级链接表，不堆砌实现细节；
- 专题与模块细节下沉至各自 `doc/<topic>.md`（小写英文单数命名，不加日期前缀，`README.md` 为固定例外）；
- 模块接口、配置、数据结构、交互行为或架构变化时，必须同步更新受影响层级的 `doc/` 与 `AGENTS.md`。

| 常见任务 | 推荐入口 |
| :--- | :--- |
| 首次了解项目与背景 | 本文件首节 → [doc-project/README.md](doc-project/README.md)（本地私有）→ [doc/README.md](doc/README.md) |
| 系统架构与依赖方向 | [doc/architecture.md](doc/architecture.md) |
| 2027 协议与画布双色板隔离 | [doc/protocol.md](doc/protocol.md) · [.agents/skills/protocol-canvas-rules/SKILL.md](.agents/skills/protocol-canvas-rules/SKILL.md) |
| `.mkui` 归档与快照版本格式 | [doc/mkui-format.md](doc/mkui-format.md) |
| 通用代码生成与 CMake 接入 | [doc/codegen.md](doc/codegen.md) · [doc/cmake.md](doc/cmake.md) |
| 视觉系统、液态玻璃与弹簧菜单 | [doc/ui-spec.md](doc/ui-spec.md) · [.agents/skills/liquid-glass-ui/SKILL.md](.agents/skills/liquid-glass-ui/SKILL.md) |
| 封装库选型与版本边界 | [doc/library.md](doc/library.md) · [pubspec.yaml](pubspec.yaml) |
| 开发验证命令与协同规范 | [doc/development.md](doc/development.md) · [.agents/skills/flutter-rust-delivery/SKILL.md](.agents/skills/flutter-rust-delivery/SKILL.md) |
| 审计与交接规范 | [doc/governance.md](doc/governance.md) · [doc-project/audit/README.md](doc-project/audit/README.md) |

## 架构分层、技能约束与复用规范

本仓库采用 **Flutter 3.50（Dart Pub Workspace）+ Rust（`flutter_rust_bridge` v2 桌面 FFI + Web WASM）** 架构：
- **严格单向依赖**：`lib/main.dart` → `lib/app/` → `lib/features/` → `lib/core/` → `packages/*`。
- **包职责边界**：
  - `packages/mokairos_protocol`：纯 Dart 2027 协议领域引擎，**严禁**引入 Flutter 或 Riverpod。
  - `packages/mokairos_ui`：视觉设计系统（主题、SurfaceLevel、自研 GLSL 液态玻璃、弹簧菜单、Toast、弹窗与协议控件），**严禁**承载业务状态或引入 Riverpod；第三方 UI/图标/编辑器类型统一在包内薄封装，禁止泄漏至 `lib/features/`。
  - `packages/mokairos_bridge`：`flutter_rust_bridge` v2 生成绑定与跨端（桌面文件路径 / Web 字节流）门面。
  - `lib/features/*` 之间**禁止横向导入**，跨视图联动统一经 `lib/core/` 状态切片与协调服务流转。
- **必读项目约束技能**：涉及画布/协议代码前必须遵守 [protocol-canvas-rules](.agents/skills/protocol-canvas-rules/SKILL.md)；涉及外观/玻璃/菜单前必须遵守 [liquid-glass-ui](.agents/skills/liquid-glass-ui/SKILL.md)；涉及桥接/分层/测试交付前必须遵守 [flutter-rust-delivery](.agents/skills/flutter-rust-delivery/SKILL.md)。
- **公共组件强制复用**：全局通知统一经 `MkToast`，右键/下拉菜单统一经 `MkPopupRoute` / `MkContextMenuRegion`，未保存离开守卫统一经 `lib/core/unsaved_guard`，玻璃容器统一经 `LiquidGlass` / `LiquidGlassHost`，核心文件与函数保留清晰中文注释。

## 合作开发模式（PM ↔ Codex 人工中转）

- **项目经理（Antigravity）**：负责规划、架构与视觉艺术设计、文档治理、契约接口定义、输出阶段性 Codex 任务书（`doc-project/tasks/M<n>-*.md`）、代码与实机审查验收、审计归档及 Git 提交；**严禁通过命令行直接调用 `codex` CLI**。
- **执行者（Codex）**：由维护者人工中转任务书触发执行；严格遵守任务书文件白名单、架构边界与自检清单，**不得擅自建 worktree、切换分支、改动外部参考仓或擅自提交 Git**。
- 涉及重型第三方库引入、兼容性冲突或重大架构取舍时，必须向维护者请示决策，不得擅自替换路线。

## 开发与验证

默认在仓库根运行以下基线命令（按里程碑与受影响范围聚焦验证；SDK 由维护者自行管理，不自动下载或降级）：

- `flutter pub get` 解析 Dart Pub Workspace 依赖。
- `dart format --output=none --set-exit-if-changed lib packages test` 校验 Dart 代码格式。
- `flutter analyze` 运行全仓静态分析。
- `dart test packages/mokairos_protocol/test` 运行纯 Dart 2027 协议领域单测。
- `flutter test` 运行组件、分层守卫与交互测试。
- `cargo test --workspace` 运行 Rust 归档、快照、协议、Codefile、Flow、C11/C++20 与 CMake 集成测试。
- `flutter_rust_bridge_codegen build-web` 构建 Web WASM 桥接产物。
- `flutter build windows --debug` / `flutter build web` 验证桌面与 Web 编译。

## 审计、交付交接与 Git 提交

每次完成功能开发、架构迁移、交互重构或发布整理，**无需维护者重复提醒**，必须自动完成闭环：
1. 同步更新受影响的多级公开 `doc/` 与模块 `AGENTS.md`（若仅本地私有规划/任务/审计变更则只更新 `doc-project/`）。
2. 在本地私有 [审计总台账](doc-project/audit/README.md) 登记本次任务，并按 `doc-project/audit/YYYYMMDD-<task>-audit.md` 写入**结构化审计与 Walkthrough 归档**（须含：审计元信息、需求追溯矩阵、协议与安全红线核查、实测命令与退出码/用例数、实机或界面 Walkthrough 结论、外部仓库零改动核验与未验证项）。
3. **Git 提交规则**：
   - 使用维护者 Git 身份，在默认分支 `main` 按中文约定式提交撰写摘要，格式为 `<type>(<scope>): <中文祈使摘要>`（如 `docs(governance): 建立 Flutter+Rust 迁移治理基座与多级文档体系`）；
   - 一般情况下**禁止新建 Git worktree**，禁止擅自 `git push`；
   - 精确暂存本次变更文件，**严禁**提交 `/doc-project/`、`**/docp/`、密钥或临时构建产物，AI **绝不写入** `**/docp/`。
