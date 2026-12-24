use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::Duration;

use mokairos_codegen::archive::pack::save_mkui_archive_with_codegen;
use mokairos_codegen::cmake_export::{
    CmakeExportOptions, build_cmake_snippet, render_cmake_module,
};
use mokairos_codegen::generate::{GenerateOptions, render_project};
use mokairos_codegen::model::{CodegenBundle, MkuiDocument, MkuiFrame, MkuiGraphic, MkuiGroup};
use mokairos_codegen::profile::get_preset;
use sha2::{Digest, Sha256};

fn cli_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_mokairos-ui"))
}

fn host_asset_and_bin() -> (&'static str, &'static str) {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => ("mokairos-ui-windows-x64.exe", "mokairos-ui.exe"),
        ("linux", "x86_64") => ("mokairos-ui-linux-x64", "mokairos-ui"),
        ("linux", "aarch64") => ("mokairos-ui-linux-arm64", "mokairos-ui"),
        ("macos", "aarch64") => ("mokairos-ui-macos-arm64", "mokairos-ui"),
        ("macos", "x86_64") => ("mokairos-ui-macos-x64", "mokairos-ui"),
        other => panic!("unsupported host in e2e test: {:?}", other),
    }
}

fn sha256_file(path: &Path) -> String {
    let bytes = fs::read(path).unwrap();
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    hex::encode(hasher.finalize())
}

fn to_cmake_path(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn to_file_url(p: &Path) -> String {
    let s = to_cmake_path(p);
    if s.starts_with('/') {
        format!("file://{s}")
    } else {
        format!("file:///{s}")
    }
}

fn sample_doc(text_val: &str) -> MkuiDocument {
    MkuiDocument {
        schema_version: 1,
        project_id: "p_cmake".into(),
        name: "CmakeE2E".into(),
        description: "".into(),
        robot_role: "infantry_3".into(),
        active_frame_id: "f1".into(),
        frames: vec![MkuiFrame {
            id: "f1".into(),
            name: "Main".into(),
            groups: vec![MkuiGroup {
                id: "g1".into(),
                name: "Core".into(),
                visible: true,
                locked: false,
                collapsed: false,
            }],
            graphics: vec![MkuiGraphic::Text {
                id: "t1".into(),
                figure_name: "TXT".into(),
                display_name: "状态".into(),
                var_key: Some("hud.status".into()),
                group_id: "g1".into(),
                layer: 1,
                color: 2,
                line_width: 2,
                dynamic: true,
                visible: true,
                locked: false,
                x: 100,
                y: 200,
                font_size: 18,
                text: text_val.into(),
            }],
        }],
        created_at: "".into(),
        updated_at: "".into(),
    }
}

fn write_test_mkui(path: &Path, text_val: &str) {
    let profile = get_preset("generic-c").unwrap().profile;
    let bundle = CodegenBundle {
        profile_toml: toml::to_string(&profile).unwrap(),
        code_files: BTreeMap::new(),
        lib_overrides: BTreeMap::new(),
    };
    save_mkui_archive_with_codegen(path, &sample_doc(text_val), None, Some(&bundle)).unwrap();
}

fn run_cmake_configure(
    src_dir: &Path,
    build_dir: &Path,
    extra_args: &[&str],
) -> std::process::Output {
    let mut cmd = Command::new("cmake");
    cmd.args([
        "-S",
        to_cmake_path(src_dir).as_str(),
        "-B",
        to_cmake_path(build_dir).as_str(),
        "-G",
        "Ninja",
    ]);
    cmd.args(["-DCMAKE_C_COMPILER=gcc", "-DCMAKE_CXX_COMPILER=g++"]);
    cmd.args(extra_args);
    cmd.output().unwrap()
}

fn run_ninja(build_dir: &Path, extra_args: &[&str]) -> std::process::Output {
    let mut cmd = Command::new("ninja");
    cmd.arg("-C").arg(build_dir);
    cmd.args(extra_args);
    cmd.output().unwrap()
}

#[test]
fn cli_rejects_blocked_profiles_before_writing_or_listing_files() {
    let dir = tempfile::tempdir().unwrap();
    let mkui = dir.path().join("draft.mkui");
    let out = dir.path().join("generated");
    let custom = dir.path().join("custom");
    let profile = dir.path().join("draft.toml");
    let mut doc = sample_doc("draft");
    let mut other = doc.frames[0].clone();
    other.id = "f2".into();
    other.name = "Other".into();
    other.graphics.clear();
    doc.frames.push(other);
    save_mkui_archive_with_codegen(&mkui, &doc, None, None).unwrap();
    let probe = Command::new(cli_bin())
        .args(["--version", "--json"])
        .output()
        .unwrap();
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    assert_eq!(info["profile_schema"], serde_json::json!([1, 2]));

    let valid_graph = r#"schema = 2
mode = "api"
[flows.status]
nodes = [
    {id="entry", kind="api_entry", params={name="update_status", group="hud", args=[{name="value",type="text"}]}},
    {id="sink", kind="graphic_sink", ref="hud.status.text", params={frameId="f1", graphicId="t1", field="text"}},
]
edges = [{from="entry.value",to="sink.in"}]
"#;
    let run = |command: &str, frame: &str| {
        let mut cli = Command::new(cli_bin());
        cli.arg(command)
            .arg("--mkui")
            .arg(&mkui)
            .arg("--profile")
            .arg(&profile)
            .arg("--base-lib")
            .arg(dir.path())
            .arg("--frames")
            .arg(frame);
        match command {
            "check" => {
                cli.arg("--json");
            }
            "generate" => {
                cli.arg("--out").arg(&out);
            }
            "scaffold" => {
                cli.arg("--custom-dir").arg(&custom);
            }
            "list-outputs" => {}
            _ => unreachable!(),
        }
        cli.output().unwrap()
    };
    fs::write(&profile, valid_graph).unwrap();
    let valid = run("check", "f1");
    assert!(
        valid.status.success(),
        "{}",
        String::from_utf8_lossy(&valid.stdout)
    );
    let disconnected = valid_graph.split_once("edges =").unwrap().0;
    for (toml, frame, expected) in [
        ("schema = [", "f1", "PROFILE_TOML_SYNTAX"),
        ("schema = 3", "f1", "PROFILE_UNSUPPORTED_SCHEMA"),
        (
            "schema = 1\npreset = 'uicrm-legacy'",
            "f1",
            "PROFILE_RECONFIGURE_REQUIRED",
        ),
        (
            "schema = 1\n[flows.old]\nnodes=[{id='op',kind='scale_offset'}]",
            "f1",
            "PROFILE_RECONFIGURE_REQUIRED",
        ),
        ("schema = 2\nmode = 'mapping'", "f1", "PROFILE_MISSING_SEND"),
        (disconnected, "f1", "FLOW_MISSING_INPUT"),
        (valid_graph, "f2", "FLOW_UNKNOWN_SINK_TARGET"),
    ] {
        fs::write(&profile, toml).unwrap();
        for cmd in ["check", "list-outputs", "generate", "scaffold"] {
            let result = run(cmd, frame);
            assert_eq!(
                result.status.code(),
                Some(2),
                "{cmd} {expected}: {result:?}"
            );
            if cmd == "check" {
                let body: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
                assert!(
                    body["diagnostics"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|d| { d["code"] == expected && d["severity"] == "error" }),
                    "missing {expected}: {body}"
                );
            } else {
                assert!(result.stdout.is_empty(), "{cmd}: {result:?}");
                assert!(
                    String::from_utf8_lossy(&result.stderr).contains(expected),
                    "{cmd}: {result:?}"
                );
            }
            assert!(
                !out.exists() && !custom.exists(),
                "{cmd} wrote files for {expected}"
            );
        }
    }
}

const POWER_C: &str = r#"#include "logic/power.h"

// 中文注释与 C 字符串中的转义应保持原样。
float scaled(float raw, float gain, float offset) {
    return raw * gain + offset;
}

const char* label(void) {
    return "battery\n";
}
"#;

fn write_mapping_project(path: &Path, text_val: &str) -> CodegenBundle {
    let mut doc = sample_doc(text_val);
    let graphics = &mut doc.frames[0].graphics;
    for index in 2..=25 {
        let mut next = graphics[0].clone();
        if let MkuiGraphic::Text {
            id,
            figure_name,
            var_key,
            text,
            ..
        } = &mut next
        {
            *id = format!("t{index}");
            *figure_name = format!("T{index:02}");
            *var_key = Some(format!("hud.status{index}"));
            *text = "123456789012345678901234567890".into();
        }
        graphics.push(next);
    }
    let bundle = CodegenBundle {
        profile_toml: r#"schema = 2
mode = "mapping"
prefix = "mk_hud"
custom_hooks = true
libraries = ["Board::Telemetry"]
[transport.send]
lang = "cpp"
include = "adapters/board.hpp"
[transport.send.call]
callee = "::board::Transmit"
result = "payload_plus_9"
args = [
    {name="cmd", type="uint16_t", source="cmd_id"},
    {name="data", type="const void*", source="data"},
    {name="len", type="size_t", source="len"},
]
[runtime]
robot_id = {lang="cpp", include="adapters/board.hpp", call={callee="::board::RobotId", args=[]}}
"#
        .into(),
        code_files: BTreeMap::from([
            ("logic/power.c".into(), POWER_C.into()),
            (
                "logic/power.h".into(),
                "float scaled(float raw, float gain, float offset);\nconst char* label(void);\n"
                    .into(),
            ),
            (
                "adapters/board.hpp".into(),
                r#"#include <stdint.h>
#include <stddef.h>
namespace board {
    size_t Transmit(uint16_t cmd, const void* data, size_t len);
    uint16_t RobotId();
}
"#
                .into(),
            ),
            (
                "adapters/board.cpp".into(),
                r#"#include "adapters/board.hpp"
#include <assert.h>
#include <string.h>

#ifndef BOARD_TELEMETRY
#error "Board::Telemetry usage requirements not propagated"
#endif

uint16_t board::RobotId() { return 3u; }

size_t board::Transmit(uint16_t cmd, const void* data, size_t len) {
    assert(cmd == 0x0301u && len == 51u);
    const char* text = static_cast<const char*>(data) + 6 + 15;
#ifdef EXPECT_V2
    assert(memcmp(text, "UPD_V2", 6) == 0);
#else
    assert(memcmp(text, "INIT_V1", 7) == 0);
#endif
    return len + 9;
}
"#
                .into(),
            ),
        ]),
        lib_overrides: BTreeMap::new(),
    };
    save_mkui_archive_with_codegen(path, &doc, None, Some(&bundle)).unwrap();
    bundle
}

#[test]
fn cmake_incremental_rebuild_base_lib_and_custom_dir_protection() {
    let dir = tempfile::tempdir().unwrap();
    let src_dir = dir.path().join("project");
    let build_dir = dir.path().join("build");
    fs::create_dir_all(src_dir.join("cmake")).unwrap();
    fs::create_dir_all(src_dir.join("ui")).unwrap();
    fs::create_dir_all(src_dir.join("base_override")).unwrap();

    let cmake_mod = render_cmake_module(&CmakeExportOptions::default()).unwrap();
    fs::write(src_dir.join("cmake/MoKairosUI.cmake"), cmake_mod).unwrap();

    let mkui_path = src_dir.join("ui/hero.mkui");
    let bundle = write_mapping_project(&mkui_path, "INIT_V1");

    // 验证外部 BASE_LIB 覆写。
    let mut custom_hdr =
        include_str!("../templates/official/public_header.h.j2").replace("\r\n", "\n");
    custom_hdr.push_str("\n/* BASE_LIB_OVERRIDE_MARKER */\n#define MK_BASE_LIB_INJECTED 42\n");
    fs::write(src_dir.join("base_override/public_header.h.j2"), custom_hdr).unwrap();

    fs::write(
        src_dir.join("main.c"),
        r#"
#include <assert.h>
#include <string.h>
#include "mk_hud.h"
#include "logic/power.h"

#ifndef MK_BASE_LIB_INJECTED
#error "BASE_LIB override was not applied"
#endif

extern int session_count;

int main(void) {
    assert(scaled(0.25f, 8.0f, 20.0f) == 22.0f);
    assert(strcmp(label(), "battery\n") == 0);
    assert(mk_hud_init() == 1);
    assert(mk_hud_poll(100) == MK_HUD_POLL_SENT);
    assert(session_count == 1);
    return 0;
}
"#,
    )
    .unwrap();

    let libs = vec!["Board::Telemetry".into()];
    let snippet = build_cmake_snippet("ui/hero.mkui", "mk_hud", &libs)
        .replace("<YOUR_FIRMWARE_TARGET>", "app")
        .replace(
            "\n)\n",
            "\n    BASE_LIB \"${CMAKE_CURRENT_SOURCE_DIR}/base_override\"\n    FRAMES f1\n)\n",
        );
    let cmake = format!(
        r#"
cmake_minimum_required(VERSION 3.10)
project(e2e_demo C CXX)
set(CMAKE_C_STANDARD 11)
add_compile_options(-Wall -Wextra -Werror)
add_executable(app main.c)
if(NOT OMIT_TELEMETRY)
    add_library(Board::Telemetry INTERFACE IMPORTED)
    set_property(TARGET Board::Telemetry PROPERTY INTERFACE_COMPILE_DEFINITIONS BOARD_TELEMETRY)
endif()
{snippet}
"#
    );
    fs::write(src_dir.join("CMakeLists.txt"), cmake).unwrap();

    let cli_arg = format!("-DMOKAIROS_UI_CLI={}", to_cmake_path(&cli_bin()));
    let cfg = run_cmake_configure(
        &src_dir,
        &build_dir,
        &[&cli_arg, "-DMOKAIROS_UI_OFFLINE=ON"],
    );
    assert!(
        cfg.status.success(),
        "cmake configure failed:\n{}",
        String::from_utf8_lossy(&cfg.stderr)
    );

    // 验证 scaffold 创建了 custom/mk_hud_custom.c，写入用户标记验证永不覆盖
    let custom_file = src_dir.join("ui/custom/mk_hud_custom.c");
    assert!(custom_file.exists());
    let user_custom_code = r#"/* USER_OWNED_NEVER_OVERWRITE */
#include "mk_hud.h"
int session_count;
void mk_hud_custom_on_session_start(void) { ++session_count; }
void mk_hud_custom_on_frame_ready(mk_hud_frame_t frame) { (void)frame; }
void mk_hud_custom_on_tick(uint32_t now_ms) { (void)now_ms; }
"#;
    fs::write(&custom_file, user_custom_code).unwrap();

    // 1. 首次构建与运行
    let b1 = run_ninja(&build_dir, &[]);
    assert!(
        b1.status.success(),
        "ninja build 1 failed:\n{}\n{}",
        String::from_utf8_lossy(&b1.stdout),
        String::from_utf8_lossy(&b1.stderr)
    );
    let exe = build_dir.join("app.exe");
    let exe_path = if exe.exists() {
        exe
    } else {
        build_dir.join("app")
    };
    assert!(Command::new(&exe_path).status().unwrap().success());

    let opts = GenerateOptions {
        mkui_name: "hero.mkui".into(),
        base_lib_dir: Some(src_dir.join("base_override")),
        frames_override: Some(vec!["f1".into()]),
        ..Default::default()
    };
    let opened = mokairos_codegen::archive::unpack::open_mkui_archive(&mkui_path).unwrap();
    let preview = render_project(&opened.document, &bundle, &opts).unwrap();
    let output = build_dir.join("mokairos_ui/mk_hud");
    assert_eq!(preview.files["code/logic/power.c"], POWER_C);
    let layout = &preview.files["src/core/mk_hud_layout.c"];
    assert!(layout.lines().count() > 75);
    for line in layout.lines() {
        assert!(
            line.matches("0x").count() <= 15,
            "unwrapped byte table: {line}"
        );
    }
    for (path, expected) in &preview.files {
        assert!(
            expected.ends_with('\n') && !expected.contains('\r'),
            "{path}"
        );
        assert_eq!(
            fs::read(output.join(path)).unwrap(),
            expected.as_bytes(),
            "{path}"
        );
    }
    let list = Command::new(cli_bin())
        .args(["list-outputs", "--mkui"])
        .arg(&mkui_path)
        .arg("--base-lib")
        .arg(src_dir.join("base_override"))
        .args(["--frames", "f1"])
        .output()
        .unwrap();
    assert!(
        list.status.success(),
        "{}",
        String::from_utf8_lossy(&list.stderr)
    );
    let mut expected: Vec<_> = preview.files.keys().map(String::as_str).collect();
    expected.push(&preview.stamp_rel_path);
    expected.sort_unstable();
    assert_eq!(
        String::from_utf8(list.stdout)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        expected
    );

    // 2. 二次构建必须为纯空操作（先验证二次 ninja 零任务，且无 CONFIGURE_DEPENDS 时 ninja -n 也为空）
    let dry = run_ninja(&build_dir, &[]);
    assert!(dry.status.success());
    let dry_out = String::from_utf8_lossy(&dry.stdout);
    assert!(
        dry_out.contains("no work to do"),
        "expected ninja no-op, got:\n{dry_out}"
    );
    assert!(
        !dry_out.contains("Re-running CMake") && !dry_out.contains("generating mk_hud"),
        "unexpected work on second build:\n{dry_out}"
    );

    // 3. 修改 .mkui 并重新构建 -> 自动再生成，且 custom/ 文件保持逐字节不被覆盖
    thread::sleep(Duration::from_millis(1200));
    write_mapping_project(&mkui_path, "UPD_V2");

    let b2 = run_ninja(&build_dir, &[]);
    assert!(
        b2.status.success(),
        "ninja build 2 failed:\n{}",
        String::from_utf8_lossy(&b2.stdout)
    );
    let b2_out = String::from_utf8_lossy(&b2.stdout);
    assert!(
        b2_out.contains("MoKairos UI: generating mk_hud"),
        "expected regeneration after .mkui edit, got:\n{b2_out}"
    );
    assert_eq!(fs::read_to_string(&custom_file).unwrap(), user_custom_code);

    // 重新配置（模拟用户再次 cmake configure）也绝不覆盖 custom/，且验证新生成文本已变成 UPD_V2
    let cfg2 = run_cmake_configure(
        &src_dir,
        &build_dir,
        &[&cli_arg, "-DCMAKE_CXX_FLAGS=-DEXPECT_V2"],
    );
    assert!(cfg2.status.success());
    assert_eq!(fs::read_to_string(&custom_file).unwrap(), user_custom_code);
    let b3 = run_ninja(&build_dir, &[]);
    assert!(b3.status.success());
    assert!(Command::new(&exe_path).status().unwrap().success());

    let missing = run_cmake_configure(&src_dir, &build_dir, &[&cli_arg, "-DOMIT_TELEMETRY=ON"]);
    assert!(!missing.status.success());
    let error = String::from_utf8_lossy(&missing.stderr);
    assert!(
        error.contains("缺少 CMake target: Board::Telemetry"),
        "{error}"
    );
    assert_eq!(fs::read_to_string(&custom_file).unwrap(), user_custom_code);

    // 4. 验证 CUSTOM_DIR 去重检测：当文件已存在目标 SOURCES 时提示跳过而不重复编译
    let dup_src = dir.path().join("dup_proj");
    let dup_build = dir.path().join("dup_build");
    fs::create_dir_all(dup_src.join("cmake")).unwrap();
    fs::create_dir_all(dup_src.join("src")).unwrap();
    fs::write(
        dup_src.join("cmake/MoKairosUI.cmake"),
        render_cmake_module(&CmakeExportOptions::default()).unwrap(),
    )
    .unwrap();
    let dup_mkui = dup_src.join("hero.mkui");
    write_test_mkui(&dup_mkui, "DUP_OK");
    fs::write(dup_src.join("src/main.c"), "int main(void){return 0;}\n").unwrap();
    fs::write(
        dup_src.join("src/mk_hud_custom.c"),
        "int custom_already_in_glob(void){return 1;}\n",
    )
    .unwrap();
    fs::write(
        dup_src.join("CMakeLists.txt"),
        r#"
cmake_minimum_required(VERSION 3.10)
project(dup_demo C)
include("${CMAKE_SOURCE_DIR}/cmake/MoKairosUI.cmake")
file(GLOB GLOB_SRCS "${CMAKE_CURRENT_SOURCE_DIR}/src/*.c")
add_executable(dup_app ${GLOB_SRCS})
mokairos_add_ui(dup_ui
    MKUI "${CMAKE_CURRENT_SOURCE_DIR}/hero.mkui"
    TARGET dup_app
    CUSTOM_DIR "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
"#,
    )
    .unwrap();
    let cfg_dup = run_cmake_configure(&dup_src, &dup_build, &[&cli_arg]);
    assert!(cfg_dup.status.success());
    let cfg_dup_out = String::from_utf8_lossy(&cfg_dup.stdout);
    assert!(cfg_dup_out.contains("跳过重复添加"));
    let b_dup = run_ninja(&dup_build, &[]);
    assert!(b_dup.status.success(), "dedup build failed");
}

#[test]
fn cmake_file_url_download_sha256_verify_tamper_reject_and_offline_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let repo_dir = dir.path().join("mock_release");
    let cache_dir = dir.path().join("cache");
    let src_dir = dir.path().join("project");
    let (asset, _) = host_asset_and_bin();

    fs::create_dir_all(repo_dir.join("v0.1.0")).unwrap();
    fs::create_dir_all(src_dir.join("cmake")).unwrap();
    let released_bin = repo_dir.join("v0.1.0").join(asset);
    fs::copy(cli_bin(), &released_bin).unwrap();
    let real_sha = sha256_file(&released_bin);
    fs::write(
        repo_dir.join("v0.1.0").join(format!("{asset}.sha256")),
        format!("{real_sha}  {asset}\n"),
    )
    .unwrap();
    fs::write(repo_dir.join("latest.txt"), "0.1.0\n").unwrap();

    fs::write(
        src_dir.join("cmake/MoKairosUI.cmake"),
        render_cmake_module(&CmakeExportOptions {
            version: Some("latest".into()),
            base_url: Some(to_file_url(&repo_dir)),
            ..Default::default()
        })
        .unwrap(),
    )
    .unwrap();
    write_test_mkui(&src_dir.join("hero.mkui"), "DL_OK");
    fs::write(
        src_dir.join("main.c"),
        "#include \"mk_hud.h\"\nint main(void){return 0;}\n",
    )
    .unwrap();
    fs::write(
        src_dir.join("CMakeLists.txt"),
        r#"
cmake_minimum_required(VERSION 3.10)
project(dl_demo C)
include("${CMAKE_SOURCE_DIR}/cmake/MoKairosUI.cmake")
add_executable(dl_app main.c)
mokairos_add_ui(dl_ui MKUI "${CMAKE_CURRENT_SOURCE_DIR}/hero.mkui" TARGET dl_app)
"#,
    )
    .unwrap();

    let cache_arg = format!("-DMOKAIROS_UI_CACHE_DIR={}", to_cmake_path(&cache_dir));

    // 1. 无缓存 + 离线 -> FATAL 且含三种提示
    let b_empty_off = dir.path().join("b_empty_off");
    let out_empty = run_cmake_configure(
        &src_dir,
        &b_empty_off,
        &[&cache_arg, "-DMOKAIROS_UI_OFFLINE=ON"],
    );
    assert!(!out_empty.status.success());
    let err_empty = String::from_utf8_lossy(&out_empty.stderr);
    assert!(
        err_empty.contains("MOKAIROS_UI_CLI"),
        "got stderr:\n{err_empty}"
    );

    // 2. 篡改期望 SHA256 -> 下载校验失败并拒绝（FATAL）
    let sha_key = match std::env::consts::OS {
        "windows" => "WINDOWS_X64",
        "linux" if std::env::consts::ARCH == "aarch64" => "LINUX_ARM64",
        "linux" => "LINUX_X64",
        "macos" if std::env::consts::ARCH == "aarch64" => "MACOS_ARM64",
        _ => "MACOS_X64",
    };
    let bad_sha_arg = format!(
        "-DMOKAIROS_UI_SHA256_{sha_key}=0000000000000000000000000000000000000000000000000000000000000000"
    );
    let b_tamper = dir.path().join("b_tamper");
    let out_tamper = run_cmake_configure(&src_dir, &b_tamper, &[&cache_arg, &bad_sha_arg]);
    assert!(!out_tamper.status.success());
    let err_tamper = String::from_utf8_lossy(&out_tamper.stderr);
    assert!(
        err_tamper.contains("SHA256"),
        "expected SHA256 rejection:\n{err_tamper}"
    );

    // 3. 正确 file:// 源下载（latest -> 0.1.0）+ SHA256 校验通过并落入持久缓存
    let b_ok = dir.path().join("b_ok");
    let out_ok = run_cmake_configure(&src_dir, &b_ok, &[&cache_arg]);
    assert!(
        out_ok.status.success(),
        "download configure failed:\n{}",
        String::from_utf8_lossy(&out_ok.stderr)
    );
    let (_, bin_name) = host_asset_and_bin();
    assert!(cache_dir.join("0.1.0").join(asset).join(bin_name).exists());
    assert!(run_ninja(&b_ok, &[]).status.success());

    // 4. 断网（错误 URL + 不命中版本）时自动回退本地缓存并打印 WARNING
    let b_fallback = dir.path().join("b_fallback");
    let out_fb = run_cmake_configure(
        &src_dir,
        &b_fallback,
        &[
            &cache_arg,
            "-DMOKAIROS_UI_VERSION=9.9.9",
            "-DMOKAIROS_UI_BASE_URL=file:///nonexistent_mokairos_repo",
        ],
    );
    assert!(
        out_fb.status.success(),
        "fallback configure failed:\n{}",
        String::from_utf8_lossy(&out_fb.stderr)
    );
    let fb_err = String::from_utf8_lossy(&out_fb.stderr);
    assert!(
        fb_err.contains("已离线回退到本地缓存 CLI: v0.1.0"),
        "expected fallback warning:\n{fb_err}"
    );
    assert!(run_ninja(&b_fallback, &[]).status.success());
}
