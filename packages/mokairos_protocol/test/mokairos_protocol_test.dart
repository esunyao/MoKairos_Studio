import 'package:mokairos_protocol/mokairos_protocol.dart';
import 'package:test/test.dart';

void main() {
  test('公开入口提供裁判系统 UI 的逻辑画布尺寸', () {
    expect((rmCanvasWidth, rmCanvasHeight), (1920, 1080));
  });
}
