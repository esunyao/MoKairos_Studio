import 'package:mokairos_bridge/mokairos_bridge.dart';
import 'package:test/test.dart';

void main() {
  test('FRB Int64List 往返保留第 54 个二进制位与最低位', () async {
    expect(await probeBridgeInt64(), BigInt.parse('9007199254740993'));
  });
}
