import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('UI 生产源码禁止导入 Riverpod 或主应用', () {
    final workspaceLib = Directory('packages/mokairos_ui/lib');
    final lib = workspaceLib.existsSync() ? workspaceLib : Directory('lib');
    expect(
      File.fromUri(lib.uri.resolve('mokairos_ui.dart')).existsSync(),
      isTrue,
    );
    final forbidden = RegExp(
      r'''\b(?:import|export)\s+[^;]*?['"]package:(?:flutter_riverpod|mokairos)/''',
    );
    for (final file in lib.listSync(recursive: true).whereType<File>()) {
      if (file.path.endsWith('.dart')) {
        expect(
          file.readAsStringSync(),
          isNot(matches(forbidden)),
          reason: file.path,
        );
      }
    }
  });
}
