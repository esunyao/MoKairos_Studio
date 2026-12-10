# 通用 RM UI 代码生成引擎与双向工作台

MoKairos Studio 通过独立的 Rust 核心库与 CLI（`rust/crates/mokairos-codegen`，可执行名 `mokairos-ui`）实现嵌入式 C/C++ 代码生成，确保**桌面端/Web 端实时预览**与 **CMake 构建期命令行生成**运行完全同一份引擎与校验规则。

## 1. 核心架构原则

1. **双模式与双通道复用用户上位机**：
   - **映射驱动 (`mapping`)**：按 `[[symbols]]` 与 `flows.*`（或 `[[bind]]`）周期性读取固件现有变量并驱动图元更新。
   - **纯数据接口 (`api`)**：生成强类型 `*_set_<ep>(...)` 与静态常量布局表，由用户代码按需调用并支持一入多汇 DAG 扇出。
   - **双通信通道**：`payload` 通道直调用户已封装的 `0x0301` 发送函数；`frame` 通道自动完成 SOF/CRC8/Seq/CRC16 整帧组包后交给底层串口 `Write`。
2. **方案 1 + 方案 3 物理目录隔离**：
   - `generated/`：100% 机器领地（`<prefix>_layout.h/.c`、`<prefix>_runtime.c`、`<prefix>_gen.c`、可选 `<prefix>_bind.cpp` 与 `<prefix>_cpp.hpp`），每次确定性全量覆写，零 `USER CODE` 注释锚点。
   - `custom/`：100% 人类领地，仅在目标文件不存在时生成一次用户钩子骨架，绝不覆盖已有手写代码。
3. **三套内置官方预设与三层基底模板覆写**：
   - 内置预设：`generic-c`、`uicrm-new`、`uicrm-legacy`。
   - 基底模板合并优先级（由高到低）：CMake/CLI `BASE_LIB` 目录 > `.mkui` 内 `codegen/lib/*.j2` > 官方内置 `templates/official/*.j2`。

## 2. Flutter 工作台四标签页（`lib/features/codegen/`）

- **配置向导 (`WizardTab`)**：一键套用官方预设、切换模式/通道/前缀/`clear_layers_on_start`、编辑用户符号与 Runtime `SymbolRef`。
- **节点编排 (`FlowTab`)**：基于 M0 实测锁定的 pub.dev 节点图封装库实现 Dify 式 DAG 编辑器，支持来源、数值/阈值/文本/Mux 变换、C 代码与图元目标汇连线及实时环路/端口类型阻断校验。
- **代码与基底 (`CodeTab`)**：基于四端纯 Flutter 代码编辑器（`re_editor` + `re_highlight`）编辑 `codegen/code/*.c` 与 `codegen/lib/*.j2`，经 Rust `codefile` 无损分块解析器自动与 `FlowTab` 节点端口双向同步。
- **打包与导出 (`ExportTab`)**：实时汇总协议预检、Profile、DAG 与代码诊断并支持点击定位；门禁通过后可打包保存 `.mkui`、导出 `MoKairosUI.cmake`、桌面直出源码目录，或在 Web 端打包为 `.zip` 下载。

相关文档：[CMake 接入规范](cmake.md) · [`.mkui` 格式规范](mkui-format.md) · [封装库选型](library.md) · [返回总纲](README.md)
