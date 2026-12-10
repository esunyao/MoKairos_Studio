# CMake 工具链模块 (`MoKairosUI.cmake`) 接入规范

MoKairos Studio 与独立 CLI（`mokairos-ui export-cmake`）均可导出独立可移植的 `MoKairosUI.cmake` 模块（兼容 **CMake 3.10+**，适配 `UICRM-Embedded` 与通用 STM32 CMake 工程），与 React 版产出的 `MoKairosUI.cmake` 契约 100% 保持兼容。

## 1. 在整车工程中接入

```cmake
include(${CMAKE_SOURCE_DIR}/cmake/MoKairosUI.cmake)

mokairos_add_ui(hud
    MKUI ${CMAKE_CURRENT_SOURCE_DIR}/ui/hud.mkui
    TARGET hero_typeC.elf
    # 可选参数：
    # PROFILE ${CMAKE_CURRENT_SOURCE_DIR}/ui/override.toml
    # BASE_LIB ${CMAKE_CURRENT_SOURCE_DIR}/ui/custom_lib
    # CUSTOM_DIR ${CMAKE_CURRENT_SOURCE_DIR}/ui/custom
    # OUTPUT_DIR ${CMAKE_CURRENT_BINARY_DIR}/generated_ui
    # FRAMES Main;Battle
)
```

- `mokairos_add_ui` 注册 `INTERFACE` 静态接口库 `<name>` 并以 `PRIVATE` 链接至 `TARGET`，自动继承整车目标的交叉编译参数与头文件路径。
- `CUSTOM_DIR` 下的手写 `.c/.cpp` 路径先规范化并与 `TARGET` 既有 `SOURCES` 去重后再挂载，`scaffold` 仅在目标文件不存在时写入。

## 2. CLI 解析、SHA256 校验与离线缓存回退

可通过 CMake Cache 变量或命令行 `-D` 定制获取策略：
- `MOKAIROS_UI_CLI`：直接指定本地 `mokairos-ui` 路径（跳过网络下载）。
- `MOKAIROS_UI_VERSION`：固定版本或 `latest`。
- `MOKAIROS_UI_BASE_URL`：Release 下载源前缀（支持镜像源与 `file:///` 本地目录）。
- `MOKAIROS_UI_OFFLINE`：设为 `ON` 时禁止联网，仅用本地 CLI 或持久化缓存。
- `MOKAIROS_UI_CACHE_DIR` / `ENV{MOKAIROS_UI_CACHE}`：持久化缓存根目录。

下载产物强制校验内置或同源 `.sha256`；网络波动或离线时按缓存回退（`latest` 按 SemVer 挑选最高缓存版本并告警）；校验损坏时以 `FATAL_ERROR` 中止并清理坏文件。

## 3. 增量构建

`.mkui`、外置 `PROFILE` 与 `BASE_LIB/*.j2` 均登记为 `CMAKE_CONFIGURE_DEPENDS` 与 `add_custom_command(DEPENDS ...)`，未变更时二次构建自动跳过。

相关文档：[通用代码生成架构](codegen.md) · [`.mkui` 格式规范](mkui-format.md) · [返回总纲](README.md)
