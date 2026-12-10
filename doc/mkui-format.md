# `.mkui` 工程归档与内置版本控制格式

`.mkui` 是 MoKairos Studio 的原生工程文件格式（与 React 版 100% 二进制互通），本质为 **标准 ZIP（Deflate）压缩包**，内部设计数据与历史快照均采用 **MessagePack** 编码，兼顾小体积、跨语言解析与 `MoKairosUI.cmake` 构建期消费。

## 1. 压缩包内部布局

```text
<project>.mkui (ZIP Archive, Deflate)
├── manifest.json                 # UTF-8 明文清单（工程大厅与外部工具无需解包 msgpack 即可读取元信息）
├── design.msgpack                # 当前工作区 MkuiDocument（MessagePack named-map）
├── codegen/                      # （可选）代码生成随包配置与自定义代码/基底覆写
│   ├── profile.toml              # Schema v1 生成配置（模式/通道/预设/符号/Bind/API/Flows）
│   ├── code/                     # 用户自由 C/C++ 代码节点文件（如 nodes.c，单文件 ≤ 1 MB）
│   └── lib/                      # 可选的自定义 MiniJinja 基底模板覆写（*.j2）
└── history/
    ├── index.msgpack             # 版本索引（commitId, parentId, versionTag, message, author, createdAt, sha256）
    └── commits/
        └── <commitId>.msgpack    # 不可变历史快照（MessagePack 编码）
```

## 2. 安全、跨端与互通约定

1. **原子写入与历史/代码保留**：桌面端保存时先写同目录临时文件再原子替换目标文件；常规保存、快照提交与快照独立导出均保留包内 `history/` 与 `codegen/*`。
2. **四端双通道兼容**：Rust 核同时提供**文件路径接口**（Windows / Linux / macOS）与**内存字节流接口**（Web WASM 经浏览器 `file_selector` 导入与下载导出），同一套 ZIP + MessagePack 编解码器零分叉。
3. **解包安全红线**：强制校验全部条目路径不含 `..`、盘符或前导斜杠（防 Zip Slip）；单条目解压上限 **50 MB**，`codegen/*` 单条目上限 **1 MB**。
4. **`.rmui` 双向兼容**：通过 `packages/mokairos_protocol` 内的 `.rmui` 适配器支持与 `RM-UI-Designer`（v1/v2 JSON）双向导入导出，导出文本统一规范化为 LF 换行。

相关文档：[通用代码生成架构](codegen.md) · [CMake 接入规范](cmake.md) · [返回总纲](README.md)
