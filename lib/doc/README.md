# Flutter 主应用

M0 通过 `main.dart` 启动桌面与 Web 的占位页。后续应用外壳、业务页面与跨视图状态按项目架构分别归入 `app/`、`features/` 和 `core/`。

默认启动页显示逻辑画布尺寸并使用 JetBrainsMono。执行 `flutter run -d windows --dart-define=MOKAIROS_DEPS_SMOKE=true` 或 `flutter run -d chrome --dart-define=MOKAIROS_DEPS_SMOKE=true` 可进入依赖验证页，检查 C++ 编辑器、图标与节点图。该开关同样适用于 Windows 和 Web 构建。桌面探针读取当前窗口标题，Web 跳过原生窗口调用。

| 任务 | 入口 |
| --- | --- |
| 查看启动代码 | [main.dart](../main.dart) |
| 定位共享包 | [共享包导航](../../packages/AGENTS.md) |
| 查找启动与依赖冒烟测试 | [测试导航](../../test/AGENTS.md) |
| 查看分层设计 | [项目架构](../../doc/architecture.md) |
