use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use mokairos_codegen::archive::pack::save_mkui_archive_with_codegen;
use mokairos_codegen::model::{CodegenBundle, MkuiDocument, MkuiFrame, MkuiGraphic, MkuiGroup};
use mokairos_codegen::profile::{
    CallArg, CallSpec, CodegenMode, CodegenProfile, FlowEdge, FlowGraph, FlowNode, FlowValueType,
    ModeOrRef, SymbolDecl, SymbolLang, SymbolRef, TransportKind, get_preset,
};
use serde_json::json;

fn demo_doc() -> MkuiDocument {
    MkuiDocument {
        schema_version: 1,
        project_id: "p_host".into(),
        name: "HostVerify".into(),
        description: "".into(),
        robot_role: "infantry_3".into(),
        active_frame_id: "f_battle".into(),
        frames: vec![
            MkuiFrame {
                id: "f_battle".into(),
                name: "Battle".into(),
                groups: vec![MkuiGroup {
                    id: "g_bat".into(),
                    name: "Battery".into(),
                    visible: true,
                    locked: false,
                    collapsed: false,
                }],
                graphics: vec![
                    MkuiGraphic::Line {
                        id: "bar".into(),
                        figure_name: "BAR".into(),
                        display_name: "电量条".into(),
                        var_key: Some("battery.bar".into()),
                        group_id: "g_bat".into(),
                        layer: 1,
                        color: 2,
                        line_width: 10,
                        dynamic: true,
                        visible: true,
                        locked: false,
                        start_x: 700,
                        start_y: 200,
                        end_x: 1100,
                        end_y: 200,
                    },
                    MkuiGraphic::Float {
                        id: "pct".into(),
                        figure_name: "PCT".into(),
                        display_name: "电压".into(),
                        var_key: Some("battery.pct".into()),
                        group_id: "g_bat".into(),
                        layer: 1,
                        color: 8,
                        line_width: 2,
                        dynamic: true,
                        visible: true,
                        locked: false,
                        x: 700,
                        y: 250,
                        font_size: 20,
                        value: 24.0,
                    },
                    MkuiGraphic::Text {
                        id: "lbl".into(),
                        figure_name: "LBL".into(),
                        display_name: "标签".into(),
                        var_key: Some("battery.label".into()),
                        group_id: "g_bat".into(),
                        layer: 1,
                        color: 6,
                        line_width: 2,
                        dynamic: false,
                        visible: true,
                        locked: false,
                        x: 700,
                        y: 290,
                        font_size: 16,
                        text: "CAP-12345678901234567890123456".into(),
                    },
                ],
            },
            MkuiFrame {
                id: "f_standby".into(),
                name: "Standby".into(),
                groups: vec![MkuiGroup {
                    id: "g_st".into(),
                    name: "St".into(),
                    visible: true,
                    locked: false,
                    collapsed: false,
                }],
                graphics: vec![MkuiGraphic::Circle {
                    id: "dot".into(),
                    figure_name: "DOT".into(),
                    display_name: "点".into(),
                    var_key: None,
                    group_id: "g_st".into(),
                    layer: 0,
                    color: 1,
                    line_width: 3,
                    dynamic: false,
                    visible: true,
                    locked: false,
                    center_x: 960,
                    center_y: 540,
                    radius: 20,
                }],
            },
        ],
        created_at: "".into(),
        updated_at: "".into(),
    }
}

fn cli_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_mokairos-ui"))
}

fn run(cmd: &mut Command) -> String {
    let out = cmd.output().unwrap_or_else(|e| panic!("{cmd:?}: {e}"));
    assert!(
        out.status.success(),
        "{cmd:?}: {}\n{}\n{}",
        out.status,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn outputs(mkui: &Path) -> String {
    run(Command::new(cli_bin())
        .args(["list-outputs", "--mkui"])
        .arg(mkui))
}

fn cpp_value(expr: &str) -> SymbolRef {
    SymbolRef {
        expr: Some(expr.into()),
        lang: SymbolLang::Cpp,
        include: Some("vehicle_ui.hpp".into()),
        ..Default::default()
    }
}

fn arg(name: &str, ty: &str, source: &str) -> CallArg {
    CallArg {
        name: name.into(),
        arg_type: ty.into(),
        source: (!source.is_empty()).then(|| source.into()),
    }
}

fn call(lang: SymbolLang, callee: &str, args: Vec<CallArg>, result: Option<&str>) -> SymbolRef {
    let header = match lang {
        SymbolLang::C => "board_io.h",
        SymbolLang::Cpp => "vehicle_ui.hpp",
    };
    SymbolRef {
        lang,
        include: Some(header.into()),
        call: Some(CallSpec {
            callee: callee.into(),
            args,
            result: result.map(str::to_owned),
        }),
        ..Default::default()
    }
}

fn node(id: &str, kind: &str, reference: Option<&str>, params: serde_json::Value) -> FlowNode {
    FlowNode {
        id: id.into(),
        kind: kind.into(),
        node_ref: reference.map(str::to_owned),
        params,
        label: None,
        position: None,
    }
}

fn edge(from: &str, to: &str) -> FlowEdge {
    FlowEdge {
        id: None,
        from: from.into(),
        to: to.into(),
    }
}

fn sink(id: &str, graphic: &str, field: &str) -> FlowNode {
    node(
        id,
        "graphic_sink",
        Some(&format!("battery.{graphic}.{field}")),
        json!({"frameId":"f_battle", "graphicId":graphic, "field":field}),
    )
}

fn battery_profile(mode: CodegenMode, kind: TransportKind) -> CodegenProfile {
    use SymbolLang::Cpp;
    let preset = match mode {
        CodegenMode::Api => "generic-c",
        CodegenMode::Mapping => "generic-mapping",
    };
    let mut profile = get_preset(preset).unwrap().profile;
    assert_eq!(profile.mode, mode);
    assert_eq!(profile.schema, 2);
    profile.transport.kind = kind;
    let mut graph = FlowGraph::default();
    let pct = match mode {
        CodegenMode::Api => {
            graph.nodes.push(node(
                "entry",
                "api_entry",
                None,
                json!({
                    "name":"update_battery", "group":"power",
                    "args":[{"name":"pct","type":"float"}, {"name":"gain","type":"float"},
                            {"name":"offset","type":"float"}]
                }),
            ));
            graph.nodes.push(node(
                "value",
                "code_fn",
                Some("scaled"),
                json!({"file":"logic/power.c"}),
            ));
            // The graph's connection order is deliberately not the C argument order.
            graph.edges.extend([
                edge("entry.offset", "value.offset"),
                edge("entry.pct", "value.raw"),
                edge("entry.gain", "value.gain"),
            ]);
            "entry.pct"
        }
        CodegenMode::Mapping => {
            match kind {
                TransportKind::Payload => {
                    profile.transport.send = Some(call(
                        Cpp,
                        "::vehicle::link->Transmit",
                        vec![
                            arg("cmd", "uint16_t", "cmd_id"),
                            arg("payload", "const void*", "data"),
                            arg("length", "size_t", "len"),
                        ],
                        Some("payload_plus_9"),
                    ));
                    profile.runtime.robot_id =
                        Some(cpp_value("::vehicle::protocol.robot_status.robot_id"));
                    profile.runtime.online =
                        Some(call(Cpp, "::vehicle::link->IsOnline", vec![], None));
                }
                TransportKind::Frame => {
                    profile.transport.write = Some(call(
                        Cpp,
                        "::vehicle::uart->Write",
                        vec![
                            arg("buffer", "const uint8_t*", "buf"),
                            arg("count", "uint32_t", "len"),
                        ],
                        Some("bytes"),
                    ));
                    profile.runtime.robot_id = Some(call(Cpp, "::vehicle::RobotId", vec![], None));
                }
            }
            profile.symbols = vec![
                SymbolDecl {
                    id: "charge".into(),
                    label: "电量".into(),
                    value_type: FlowValueType::Float,
                    target_ref: cpp_value("::vehicle::battery.pct"),
                },
                SymbolDecl {
                    id: "reading".into(),
                    label: "电压".into(),
                    value_type: FlowValueType::Float,
                    target_ref: call(
                        Cpp,
                        "::vehicle::battery.sample",
                        vec![
                            arg("raw", "float", ""),
                            arg("gain", "float", ""),
                            arg("offset", "float", ""),
                        ],
                        None,
                    ),
                },
            ];
            graph.nodes.extend([
                node("charge", "symbol_source", Some("symbol:charge"), json!({})),
                node("gain", "const", None, json!({"type":"float", "value":8.0})),
                node(
                    "offset",
                    "const",
                    None,
                    json!({"type":"float", "value":20.0}),
                ),
                node("value", "external_fn", Some("symbol:reading"), json!({})),
            ]);
            graph.edges.extend([
                edge("offset.out", "value.offset"),
                edge("charge.out", "value.raw"),
                edge("gain.out", "value.gain"),
            ]);
            "charge.out"
        }
    };
    graph.nodes.extend([
        node(
            "shade",
            "code_fn",
            Some("battery_color"),
            json!({"file":"logic/power.c"}),
        ),
        sink("number", "pct", "value"),
        sink("bar", "bar", "percent"),
        sink("color", "bar", "color"),
    ]);
    graph.edges.extend([
        edge("value.out", "shade.voltage"),
        edge("value.out", "number.in"),
        edge(pct, "bar.in"),
        edge("shade.out", "color.in"),
    ]);
    profile.flows.insert("power".into(), graph);
    profile
}

fn save_design(path: &Path, doc: &MkuiDocument, profile: &CodegenProfile) {
    let bundle = CodegenBundle {
        profile_toml: toml::to_string(profile).unwrap(),
        code_files: BTreeMap::from([
            ("logic/power.c".into(), include_str!("host/power.c").into()),
            ("logic/power.h".into(), include_str!("host/power.h").into()),
        ]),
        lib_overrides: BTreeMap::new(),
    };
    save_mkui_archive_with_codegen(path, doc, None, Some(&bundle)).unwrap();
}

fn is_source(path: &str) -> bool {
    path.ends_with(".c") || path.ends_with(".cpp")
}

fn compile_and_run_c_and_cpp(root: &Path, manifest: &str, defines: &[&str]) {
    let generated = root.join("generated");
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/host");
    let mut objects = Vec::new();
    let compile = |relative: &str, src: &Path, user_fixture: bool| {
        let obj = root.join("obj").join(format!("{relative}.o"));
        fs::create_dir_all(obj.parent().unwrap()).unwrap();
        let mut cmd = if relative.ends_with(".cpp") {
            let mut cpp = Command::new("g++");
            cpp.args(["-std=c++20", "-fno-exceptions"]);
            cpp
        } else {
            let mut c = Command::new("gcc");
            c.arg("-std=c11");
            c
        };
        if user_fixture {
            cmd.args(defines);
        }
        run(cmd
            .args(["-Wall", "-Wextra", "-Werror", "-I"])
            .arg(generated.join("include"))
            .arg("-I")
            .arg(generated.join("code"))
            .arg("-I")
            .arg(&fixtures)
            .arg("-c")
            .arg(src)
            .arg("-o")
            .arg(&obj));
        obj
    };
    for rel in manifest.lines() {
        let path = generated.join(rel);
        assert!(path.is_file(), "missing {}", path.display());
        if !rel.ends_with(".stamp") {
            let content = fs::read_to_string(&path).unwrap();
            assert!(
                content.ends_with('\n') && !content.contains('\r'),
                "{rel}: expected LF"
            );
        }
        if is_source(rel) {
            objects.push(compile(rel, &path, false));
        }
    }
    let symbols = run(Command::new("nm")
        .args(["-C", "--defined-only"])
        .args(&objects));
    assert!(
        !symbols.contains("vehicle::"),
        "generated objects own host definitions: {symbols}"
    );
    if !defines.contains(&"-DTEST_FRAME") {
        for forbidden in [
            "CRC8_TAB",
            "CRC16_TAB",
            "builtin_crc",
            "g_seq",
            "__rt_write",
        ] {
            assert!(
                !symbols.contains(forbidden),
                "payload owns {forbidden}: {symbols}"
            );
        }
    }
    for file in ["session.c", "vehicle.cpp"] {
        objects.push(compile(file, &fixtures.join(file), true));
    }
    objects.push(compile(
        "custom.c",
        &root.join("custom/mk_hud_custom.c"),
        true,
    ));
    let exe = root.join("session.exe");
    run(Command::new("g++").args(&objects).arg("-o").arg(&exe));
    run(&mut Command::new(exe));
}

enum UartAdapter {
    Context,
    Bool,
}

fn exercise_host(mut profile: CodegenProfile, variant: Option<UartAdapter>) {
    use SymbolLang::{C, Cpp};
    let mut defines = vec![];
    if profile.transport.kind == TransportKind::Frame {
        defines.push("-DTEST_FRAME");
    }
    if profile.mode == CodegenMode::Api {
        defines.push("-DTEST_API");
    } else {
        profile.runtime.now_ms = Some(call(C, "ClockMs", vec![], None));
        profile.runtime.port_ready = Some(call(C, "PortReady", vec![], None));
        profile.runtime.lock = Some(call(C, "BoardLock", vec![], None));
        profile.runtime.unlock = Some(call(C, "BoardUnlock", vec![], None));
        if profile.transport.kind == TransportKind::Frame {
            profile.runtime.online = Some(call(C, "IsConnected", vec![], None));
        }
    }
    match variant {
        Some(UartAdapter::Context) => {
            defines.push("-DTEST_CONTEXT");
            profile.transport.write = Some(call(
                C,
                "WriteRefereeUart",
                vec![
                    arg("context", "void*", "context:uart_ctx"),
                    arg("buffer", "const uint8_t*", "buf"),
                    arg("bytes", "size_t", "len"),
                ],
                Some("tx"),
            ));
            profile.transport.crc8 = ModeOrRef::Ref(call(
                C,
                "AppendHeaderCrc",
                vec![
                    arg("buffer", "uint8_t*", "buf"),
                    arg("bytes", "size_t", "len"),
                ],
                None,
            ));
            profile.transport.crc16 = ModeOrRef::Ref(call(
                C,
                "AppendFrameCrc",
                vec![
                    arg("bytes", "uint32_t", "len"),
                    arg("buffer", "uint8_t*", "buf"),
                ],
                None,
            ));
            profile.transport.seq = ModeOrRef::Ref(call(C, "NextSequence", vec![], None));
        }
        Some(UartAdapter::Bool) => {
            defines.push("-DTEST_BOOL");
            profile.transport.write = Some(call(
                Cpp,
                "::vehicle::uart->Accept",
                vec![
                    arg("bytes", "size_t", "len"),
                    arg("buffer", "const void*", "buf"),
                ],
                Some("bool"),
            ));
        }
        None => {}
    }
    profile.cpp_wrapper = true;
    profile.custom_hooks = true;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mkui = root.join("battery.mkui");
    let mut doc = demo_doc();
    // Stress the layout tables without changing the first frame's two Add packets.
    for i in 0..22 {
        let mut dot = doc.frames[1].graphics[0].clone();
        if let MkuiGraphic::Circle {
            id, figure_name, ..
        } = &mut dot
        {
            *id = format!("dot_{i}");
            *figure_name = format!("D{i:02}");
        }
        doc.frames[1].graphics.push(dot);
    }
    save_design(&mkui, &doc, &profile);
    let manifest = outputs(&mkui);
    let generated = root.join("generated");
    let custom = root.join("custom");
    let generate = || {
        run(Command::new(cli_bin())
            .args(["generate", "--mkui"])
            .arg(&mkui)
            .arg("--out")
            .arg(&generated));
        run(Command::new(cli_bin())
            .args(["scaffold", "--mkui"])
            .arg(&mkui)
            .arg("--custom-dir")
            .arg(&custom));
    };
    generate();
    let hook = custom.join("mk_hud_custom.c");
    assert!(hook.is_file());
    let implementation = include_str!("host/hooks.c");
    fs::write(&hook, implementation).unwrap();
    generate();
    assert_eq!(fs::read_to_string(hook).unwrap(), implementation);
    assert_eq!(
        fs::read_to_string(generated.join("code/logic/power.c")).unwrap(),
        include_str!("host/power.c").replace("\r\n", "\n")
    );
    assert_eq!(
        generated.join("src/integration/mk_hud_bind.cpp").exists(),
        profile.mode == CodegenMode::Mapping
    );
    compile_and_run_c_and_cpp(root, &manifest, &defines);
}

#[test]
fn api_payload() {
    exercise_host(
        battery_profile(CodegenMode::Api, TransportKind::Payload),
        None,
    );
}

#[test]
fn api_frame() {
    exercise_host(
        battery_profile(CodegenMode::Api, TransportKind::Frame),
        None,
    );
}

#[test]
fn mapping_payload() {
    exercise_host(
        battery_profile(CodegenMode::Mapping, TransportKind::Payload),
        None,
    );
}

#[test]
fn mapping_uart() {
    exercise_host(
        battery_profile(CodegenMode::Mapping, TransportKind::Frame),
        None,
    );
}

#[test]
fn mapping_uart_context_external_crc_and_seq() {
    exercise_host(
        battery_profile(CodegenMode::Mapping, TransportKind::Frame),
        Some(UartAdapter::Context),
    );
}

#[test]
fn mapping_uart_bool_and_reordered_args() {
    exercise_host(
        battery_profile(CodegenMode::Mapping, TransportKind::Frame),
        Some(UartAdapter::Bool),
    );
}

const VEHICLE_REVISION: &str = "8001fdbd2e4436890bfbc336e71e8c821172ddb4";
const VEHICLE_TARGETS: [(&str, CodegenMode, TransportKind); 3] = [
    ("verify_api", CodegenMode::Api, TransportKind::Payload),
    (
        "verify_payload",
        CodegenMode::Mapping,
        TransportKind::Payload,
    ),
    ("verify_uart", CodegenMode::Mapping, TransportKind::Frame),
];

fn prepare_vehicle(source: &Path) {
    let root_cmake = source.join("CMakeLists.txt");
    let original = fs::read_to_string(&root_cmake).unwrap();
    let edited = original
        .replace("add_subdirectory(programs)", "add_subdirectory(verify)")
        .replace("add_subdirectory(examples)", "");
    assert!(
        edited.contains("add_subdirectory(boards)") && edited.contains("add_subdirectory(verify)")
    );
    fs::write(root_cmake, edited).unwrap();
    let verify = source.join("verify");
    fs::create_dir(&verify).unwrap();
    run(Command::new(cli_bin())
        .args(["export-cmake", "--out"])
        .arg(verify.join("MoKairosUI.cmake")));
    let mut cmake = String::from("include(${CMAKE_CURRENT_SOURCE_DIR}/MoKairosUI.cmake)\n");
    let doc = demo_doc();
    for (name, mode, kind) in VEHICLE_TARGETS {
        let target = verify.join(name);
        fs::create_dir(&target).unwrap();
        fs::write(target.join("main.cpp"), include_str!("vehicle/main.cpp")).unwrap();
        fs::write(
            target.join("vehicle_ui.hpp"),
            include_str!("vehicle/vehicle_ui.hpp"),
        )
        .unwrap();
        save_design(
            &target.join("battery.mkui"),
            &doc,
            &battery_profile(mode, kind),
        );
        let define = match (mode, kind) {
            (CodegenMode::Api, _) => "VEHICLE_API",
            (_, TransportKind::Frame) => "VEHICLE_UART",
            _ => "VEHICLE_PAYLOAD",
        };
        fs::write(
            target.join("CMakeLists.txt"),
            format!(
                r#"uicrm_add_arm_executable({name}
    TARGET DJI_Board_TypeC_general
    SOURCES main.cpp
    INCLUDES "${{CMAKE_CURRENT_SOURCE_DIR}}"
    DEFINES {define})
mokairos_add_ui({name}_ui
    MKUI "${{CMAKE_CURRENT_SOURCE_DIR}}/battery.mkui"
    TARGET {name}.elf)
"#
            ),
        )
        .unwrap();
        cmake.push_str(&format!("add_subdirectory({name})\n"));
    }
    fs::write(verify.join("CMakeLists.txt"), cmake).unwrap();
}

fn verify_arm_outputs(source: &Path, build: &Path) {
    let database: Vec<serde_json::Value> =
        serde_json::from_slice(&fs::read(build.join("compile_commands.json")).unwrap()).unwrap();
    for (name, mode, kind) in VEHICLE_TARGETS {
        let target = build.join("verify").join(name);
        let mkui = source.join("verify").join(name).join("battery.mkui");
        for file in outputs(&mkui).lines().filter(|p| is_source(p)) {
            let suffix = format!("/mokairos_ui/{name}_ui/{file}");
            let mut commands = database.iter().filter(|row| {
                row["file"]
                    .as_str()
                    .unwrap()
                    .replace('\\', "/")
                    .ends_with(&suffix)
            });
            let row = commands
                .next()
                .unwrap_or_else(|| panic!("not compiled: {suffix}"));
            assert!(
                commands.next().is_none(),
                "compiled more than once: {suffix}"
            );
            let cmd = row["command"].as_str().unwrap();
            for flag in [
                "-mcpu=cortex-m4",
                "-mfloat-abi=hard",
                "-DSTM32F407xx",
                "-Werror",
            ] {
                assert!(cmd.contains(flag), "missing {flag}: {cmd}");
            }
            assert!(
                cmd.contains(&format!("{name}.elf.dir")),
                "wrong owner: {cmd}"
            );
            if file.ends_with(".cpp") {
                assert!(cmd.contains("-fno-exceptions"), "{cmd}");
            }
        }
        for ext in ["elf", "bin", "hex", "map"] {
            let artifact = target.join(format!("{name}.{ext}"));
            assert!(
                fs::metadata(&artifact).unwrap().len() > 0,
                "empty {}",
                artifact.display()
            );
        }
        let elf = target.join(format!("{name}.elf"));
        let map = fs::read(target.join(format!("{name}.map"))).unwrap();
        let map = String::from_utf8_lossy(&map);
        let nm = run(Command::new("arm-none-eabi-nm")
            .args(["-C", "--defined-only"])
            .arg(&elf));
        for layout in ["mk_hud_fig_base", "mk_hud_frames", "mk_hud_packs"] {
            assert!(map.contains(layout), "{name} missing {layout} in link map");
            assert!(
                nm.lines().any(|l| l.ends_with(&format!(" R {layout}"))),
                "{name}: layout is not read-only: {layout}"
            );
        }
        for (object, wanted) in [
            ("vehicle::uart", true),
            ("vehicle::link", kind == TransportKind::Payload),
            ("vehicle::protocol", kind == TransportKind::Payload),
            ("vehicle::battery", mode == CodegenMode::Mapping),
        ] {
            let copies = nm
                .lines()
                .filter(|l| l.split_whitespace().last() == Some(object))
                .count();
            assert_eq!(copies, wanted as usize, "{name}: {object}");
        }
        // STM32F4 的 Write<FromISR> 在任务上下文实例化为 Write<false>。
        assert!(
            nm.contains("bsp::UART::Write<false>("),
            "{name}: missing task UART writer"
        );
        assert!(
            nm.lines().any(|line| line.ends_with(" T mk_hud_poll")),
            "{name}: missing poll"
        );
        assert_eq!(
            nm.contains("referee::Referee::Transmit("),
            kind == TransportKind::Payload,
            "{name}"
        );
        assert_eq!(
            nm.contains("mk_hud_update_battery"),
            mode == CodegenMode::Api,
            "{name}"
        );
        let size = run(Command::new("arm-none-eabi-size").arg(&elf));
        let mut fields = size.lines().nth(1).unwrap().split_whitespace();
        let mut next = || fields.next().unwrap().parse::<u64>().unwrap();
        let (text, data, bss) = (next(), next(), next());
        println!(
            "{name}: Flash={} B (text+data), RAM={} B (data+bss)",
            text + data,
            data + bss
        );
    }
}

#[test]
#[ignore = "requires the pinned UICRM_REPO, CMake/Ninja and GNU Arm Embedded toolchain"]
fn vehicle_arm_integration() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(
        std::env::var_os("UICRM_REPO").expect("set UICRM_REPO relative to Studio or absolute"),
    );
    let workspace = tempfile::tempdir().unwrap();
    let archive = workspace.path().join("vehicle.tar");
    let source = workspace.path().join("src");
    let build = workspace.path().join("build");
    fs::create_dir(&source).unwrap();
    run(Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["archive", "--format=tar"])
        .arg(format!("--output={}", archive.display()))
        .arg(VEHICLE_REVISION));
    run(Command::new("tar")
        .arg("-xf")
        .arg(&archive)
        .arg("-C")
        .arg(&source));
    prepare_vehicle(&source);
    run(Command::new("cmake")
        .arg("-S")
        .arg(&source)
        .arg("-B")
        .arg(&build)
        .args([
            "-G",
            "Ninja",
            "-DUICRM_BUILD_ARM=ON",
            "-DMOKAIROS_UI_OFFLINE=ON",
        ])
        .arg(format!("-DMOKAIROS_UI_CLI={}", cli_bin().display())));
    let log = run(Command::new("cmake")
        .arg("--build")
        .arg(&build)
        .arg("--target")
        .args(VEHICLE_TARGETS.map(|(name, _, _)| format!("{name}.elf")))
        .args(["--parallel", "8"]));
    for line in log
        .lines()
        .filter(|s| s.contains("Linking") || s.contains("RAM:") || s.contains("FLASH:"))
    {
        println!("{line}");
    }
    verify_arm_outputs(&source, &build);
}
