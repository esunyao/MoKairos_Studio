import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mokairos/main.dart';

void main() {
  testWidgets('M0 启动页使用已打包的 JetBrainsMono 字体', (tester) async {
    await tester.pumpWidget(const MyApp());
    final title = tester.widget<Text>(
      find.text('MoKairos Studio · M0\n1920 × 1080'),
    );
    expect(title.style?.fontFamily, 'JetBrainsMono');
    for (final asset in [
      'assets/fonts/JetBrainsMono-Regular.ttf',
      'assets/images/rm-client-background.png',
    ]) {
      expect((await rootBundle.load(asset)).lengthInBytes, greaterThan(0));
    }
  });
}
