import 'package:flutter/widgets.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:re_editor/re_editor.dart';
import 'package:re_highlight/languages/cpp.dart';
import 'package:re_highlight/styles/atom-one-dark.dart';
import 'package:re_highlight/styles/atom-one-light.dart';
import 'package:vyuh_node_flow/vyuh_node_flow.dart';

/// 在宿主的 Scaffold 中挂载 M0 图标、C++ 编辑器和节点图兼容性探针。
class MkDependencySmokePanel extends StatefulWidget {
  const MkDependencySmokePanel({super.key});

  @override
  State<MkDependencySmokePanel> createState() => _MkDependencySmokePanelState();
}

class _MkDependencySmokePanelState extends State<MkDependencySmokePanel> {
  final _code = CodeLineEditingController.fromText(
    'constexpr int square(int value) {\n  return value * value;\n}',
  );
  final _graph = NodeFlowController<String, Object?>(
    nodes: [
      Node<String>(
        id: 'square',
        type: 'function',
        position: const Offset(20, 16),
        size: const Size(144, 52),
        data: 'square(value)',
      ),
    ],
  );

  @override
  void dispose() {
    _code.dispose();
    _graph.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final dark = DefaultTextStyle.of(context).style.color?.computeLuminance();
    final darkSurface = dark == null
        ? MediaQuery.platformBrightnessOf(context) == Brightness.dark
        : dark > 0.5;
    final colors = darkSurface ? atomOneDarkTheme : atomOneLightTheme;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Row(
          children: [
            Icon(LucideIcons.braces),
            SizedBox(width: 8),
            Flexible(child: Text('C++')),
          ],
        ),
        const SizedBox(height: 8),
        SizedBox(
          height: 112,
          child: CodeEditor(
            controller: _code,
            padding: const EdgeInsets.all(8),
            style: CodeEditorStyle(
              fontFamily: 'JetBrainsMono',
              textColor: colors['root']!.color,
              backgroundColor: colors['root']!.backgroundColor,
              codeTheme: CodeHighlightTheme(
                languages: {'cpp': CodeHighlightThemeMode(mode: langCpp)},
                theme: colors,
              ),
            ),
          ),
        ),
        const SizedBox(height: 12),
        SizedBox(
          height: 160,
          child: NodeFlowEditor<String, Object?>(
            controller: _graph,
            theme: darkSurface ? NodeFlowTheme.dark : NodeFlowTheme.light,
            nodeBuilder: (context, node) => Center(child: Text(node.data)),
          ),
        ),
      ],
    );
  }
}
