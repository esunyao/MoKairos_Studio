# mokairos_ui

本包为 MoKairos Studio 的桌面与 Web 界面提供公共组件。M0 提供依赖兼容性探针，宿主导入 `package:mokairos_ui/mokairos_ui.dart`，在 `Scaffold.body` 中挂载 `const MkDependencySmokePanel()`。

面板显示 Lucide 图标、绑定 C++ 高亮的可编辑示例和一个函数节点。示例数据与控制器由面板管理，卸载时释放。第三方类型仅在包内使用。

[包内导航](../AGENTS.md) · [库选型](../../../doc/library.md)
