import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:mokairos_ui/mokairos_ui.dart';
import 'package:re_editor/re_editor.dart';
import 'package:re_highlight/languages/cpp.dart';
import 'package:vyuh_node_flow/vyuh_node_flow.dart';

void main() {
  testWidgets('面板显示 Lucide 图标、C++ 编辑器与真实函数节点', (tester) async {
    await tester.pumpWidget(
      WidgetsApp(
        color: const Color(0xff0d1117),
        home: const MkDependencySmokePanel(),
        pageRouteBuilder: _pageRoute,
      ),
    );
    await tester.pump();

    expect(find.byIcon(LucideIcons.braces), findsOneWidget);
    final editor = tester.widget<CodeEditor>(find.byType(CodeEditor));
    expect(editor.controller!.text, contains('constexpr int square'));
    expect(editor.style!.codeTheme!.languages['cpp']!.mode, same(langCpp));
    expect(editor.style!.codeTheme!.theme['keyword']?.color, isNotNull);
    final graph = find.byType(NodeFlowEditor<String, Object?>);
    expect(
      find.descendant(of: graph, matching: find.text('square(value)')),
      findsOneWidget,
    );
  });
}

PageRoute<T> _pageRoute<T>(RouteSettings settings, WidgetBuilder builder) =>
    PageRouteBuilder<T>(
      settings: settings,
      pageBuilder: (context, animation, secondaryAnimation) => builder(context),
    );
