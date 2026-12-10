import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mokairos/main.dart' show probeDesktopWindow;
import 'package:mokairos_ui/mokairos_ui.dart';

void main() {
  test('窗口探针仅在桌面读取原生标题', () {
    var reads = 0;
    probeDesktopWindow(() {
      reads++;
      return 'MoKairos Studio';
    });
    expect(reads, kIsWeb ? 0 : 1);
  });

  testWidgets('应用 Scaffold 可挂载并卸载公共依赖探针', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: MkDependencySmokePanel())),
    );
    await tester.pump();

    final panel = find.byType(MkDependencySmokePanel);
    expect(
      find.descendant(of: panel, matching: find.byType(Icon)),
      findsWidgets,
    );
    expect(
      find.descendant(of: panel, matching: find.text('square(value)')),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
