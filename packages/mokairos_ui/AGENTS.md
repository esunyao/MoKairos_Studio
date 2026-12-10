# UI 设计系统

仓库约束见[根 AGENTS.md](../../AGENTS.md)。外观与材质遵循 [liquid-glass-ui](../../.agents/skills/liquid-glass-ui/SKILL.md)。

- [模块说明](doc/README.md)记录对外入口与挂载方式。
- [公共组件](lib/mokairos_ui.dart)在包内封装图标、代码编辑器与节点图库。
- [组件测试](test/mokairos_ui_test.dart)检查真实控件与语法配置，[分层测试](test/ui_layering_test.dart)扫描生产源码的导入。
