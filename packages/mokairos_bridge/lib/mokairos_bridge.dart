import 'package:flutter_rust_bridge/flutter_rust_bridge.dart' as frb;

/// M0 依赖冒烟：用 FRB 的平台适配列表往返一个不能用 double 精确表示的整数。
Future<BigInt> probeBridgeInt64() async {
  final words = frb.Int64List(1);
  words[0] = (BigInt.one << 53) + BigInt.one;
  return words[0];
}
