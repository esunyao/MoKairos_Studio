import 'package:collection/collection.dart';
import 'package:file_selector/file_selector.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mokairos_bridge/mokairos_bridge.dart';
import 'package:mokairos_protocol/mokairos_protocol.dart';
import 'package:mokairos_ui/mokairos_ui.dart';
import 'package:path/path.dart' as path;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';
import 'package:window_manager/window_manager.dart';

const _smoke = bool.fromEnvironment('MOKAIROS_DEPS_SMOKE');

/// 探针启动时初始化桌面窗口插件；默认启动页无需访问原生窗口。
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (_smoke) {
    await _probeDependencies();
  }
  runApp(const MyApp());
}

/// 走一遍平台插件与基础库的公开接口，保留正常启动路径的最小开销。
Future<void> _probeDependencies() async {
  const fileType = XTypeGroup(label: 'MoKairos', extensions: ['mkui']);
  final container = ProviderContainer();
  try {
    final extension = container.read(
      Provider((_) => fileType.extensions?.firstOrNull),
    );
    final filename = path.setExtension(const Uuid().v4(), '.$extension');
    final route = GoRoute(path: '/', builder: (_, _) => const MyApp());
    final preference = await SharedPreferencesAsync().getBool(
      'mokairos.m0.probe',
    );
    final bridgeValue = await probeBridgeInt64();
    debugPrint('M0 probe: ${route.path} $filename $preference $bridgeValue');
    probeDesktopWindow(() => WindowManager.instance.getCurrent()?.title);
  } finally {
    container.dispose();
  }
}

/// Web 没有原生窗口。延迟读取以确保 Web 不会初始化桌面 FFI。
void probeDesktopWindow(String? Function() readTitle) {
  if (!kIsWeb) {
    debugPrint('M0 window: ${readTitle()}');
  }
}

class MyApp extends StatelessWidget {
  const MyApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'MoKairos Studio',
      theme: ThemeData(
        brightness: Brightness.dark,
        colorSchemeSeed: const Color(0xFF00D4FF),
      ),
      home: const Scaffold(
        body: _smoke
            ? MkDependencySmokePanel()
            : Center(
                child: Text(
                  'MoKairos Studio · M0\n$rmCanvasWidth × $rmCanvasHeight',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontFamily: 'JetBrainsMono', fontSize: 24),
                ),
              ),
      ),
    );
  }
}
