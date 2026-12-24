//! 代码生成、节点解析、CMake 导出与源码目录直出 Tauri IPC 命令

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::model::{CodegenBundle, MkuiDocument};
use mokairos_codegen::cmake_export::{
    CmakeExportOptions, build_cmake_snippet, render_cmake_module,
};
use mokairos_codegen::codefile::{ParsedCodeFile, parse_c_file};
use mokairos_codegen::error::Diagnostic;
use mokairos_codegen::generate::{
    GenerateOptions, builtin_base_templates, render_project, scaffold_custom_dir,
    write_generated_to_dir, write_if_changed,
};
use mokairos_codegen::profile::{
    CodegenPresetInfo, CodegenProfile, builtin_presets, is_valid_prefix, prepare_profile,
    validate_libraries, validate_profile_toml_and_code,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodegenPreviewResult {
    pub prefix: String,
    pub files: BTreeMap<String, String>,
    pub output_list: Vec<String>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCmakeResult {
    pub cmake_path: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSourcesResult {
    pub target_dir: String,
    pub written_files: Vec<String>,
    pub custom_scaffold_path: Option<String>,
    pub custom_scaffold_created: bool,
    pub diagnostics: Vec<Diagnostic>,
}

/// 加载内置官方预设清单
#[tauri::command]
pub fn codegen_load_presets() -> Vec<CodegenPresetInfo> {
    builtin_presets()
}

/// 加载官方内置基底 lib 模板全文（供代码页只读查看与一键覆写）
#[tauri::command]
pub fn codegen_load_builtin_base_lib() -> BTreeMap<String, String> {
    builtin_base_templates()
}

/// 解析 profile.toml 为完整结构
#[tauri::command]
pub fn codegen_parse_profile(
    profile_toml: String,
    document: MkuiDocument,
    code_files: BTreeMap<String, String>,
) -> Result<CodegenProfile, Diagnostic> {
    prepare_profile(&profile_toml, &document, &code_files)
}

/// 校验生成配置、设计文档与代码文件
#[tauri::command]
pub fn codegen_validate_profile(
    profile_toml: String,
    document: MkuiDocument,
    code_files: BTreeMap<String, String>,
) -> Vec<Diagnostic> {
    validate_profile_toml_and_code(&profile_toml, &document, &code_files)
}

/// 运行代码生成预览（与 CLI 使用完全同一份 Rust 渲染实现）
#[tauri::command]
pub fn codegen_preview(
    document: MkuiDocument,
    codegen: CodegenBundle,
    mkui_name: Option<String>,
) -> AppResult<CodegenPreviewResult> {
    let opts = GenerateOptions {
        mkui_name: mkui_name.unwrap_or_else(|| format!("{}.mkui", document.name)),
        ..Default::default()
    };
    let generated = render_project(&document, &codegen, &opts)?;
    Ok(CodegenPreviewResult {
        prefix: generated.prefix,
        files: generated.files,
        output_list: generated.output_list,
        diagnostics: generated.diagnostics,
    })
}

/// 无损解析单个代码节点文件并返回函数签名目录
#[tauri::command]
pub fn codegen_parse_codefile(path: String, content: String, prefix: String) -> ParsedCodeFile {
    parse_c_file(&path, &content, &prefix)
}

/// 导出 cmake/MoKairosUI.cmake 并返回 CMakeLists 接入片段
#[tauri::command]
pub fn codegen_export_cmake(
    target_dir: String,
    mkui_file_name: String,
    prefix: String,
    libraries: Vec<String>,
    version: Option<String>,
    base_url: Option<String>,
) -> AppResult<ExportCmakeResult> {
    if !is_valid_prefix(&prefix) {
        return Err(AppError::Profile(format!("无效的生成符号前缀：{prefix}")));
    }
    let libraries = validate_libraries(&libraries).map_err(|d| AppError::Profile(d.message))?;
    let dir = PathBuf::from(&target_dir);
    fs::create_dir_all(&dir)?;
    let cmake_file = dir.join("MoKairosUI.cmake");
    let content = render_cmake_module(&CmakeExportOptions {
        version,
        base_url,
        ..Default::default()
    })?;
    write_if_changed(&cmake_file, &content)?;
    let snippet = build_cmake_snippet(&mkui_file_name, &prefix, &libraries);
    Ok(ExportCmakeResult {
        cmake_path: cmake_file.to_string_lossy().replace('\\', "/"),
        snippet,
    })
}

/// 直接将生成好的 C/C++ UI 源码导出到指定目录（可选同时初始化 custom/ 骨架）
#[tauri::command]
pub fn codegen_export_sources(
    document: MkuiDocument,
    codegen: CodegenBundle,
    target_dir: String,
    include_custom_scaffold: bool,
    mkui_name: Option<String>,
) -> AppResult<ExportSourcesResult> {
    let dir = PathBuf::from(&target_dir);
    let opts = GenerateOptions {
        mkui_name: mkui_name.unwrap_or_else(|| format!("{}.mkui", document.name)),
        ..Default::default()
    };
    let generated = render_project(&document, &codegen, &opts)?;
    if generated.diagnostics.iter().any(|d| d.is_error()) {
        return Err(AppError::Codegen(
            generated
                .diagnostics
                .iter()
                .filter(|d| d.is_error())
                .map(|d| d.message.clone())
                .collect::<Vec<_>>()
                .join("；"),
        ));
    }

    // 同步会删除清单外文件，绝不把用户选择的工程根目录作为同步根。
    let gen_out_dir = dir.join("generated");
    let stamp = gen_out_dir.join(&generated.stamp_rel_path);
    write_generated_to_dir(&generated, &gen_out_dir, Some(&stamp))?;

    let mut custom_path = None;
    let mut custom_created = false;
    if include_custom_scaffold {
        let (path, created) = scaffold_custom_dir(&codegen, None, None, &dir.join("custom"))?;
        custom_path = Some(path.to_string_lossy().replace('\\', "/"));
        custom_created = created;
    }

    Ok(ExportSourcesResult {
        target_dir: dir.to_string_lossy().replace('\\', "/"),
        written_files: generated.output_list,
        custom_scaffold_path: custom_path,
        custom_scaffold_created: custom_created,
        diagnostics: generated.diagnostics,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MkuiFrame, MkuiGraphic, MkuiGroup};

    fn document() -> MkuiDocument {
        MkuiDocument {
            schema_version: 1,
            project_id: "project".into(),
            name: "电量监视".into(),
            description: String::new(),
            robot_role: "infantry_3".into(),
            active_frame_id: "f".into(),
            created_at: String::new(),
            updated_at: String::new(),
            frames: vec![MkuiFrame {
                id: "f".into(),
                name: "主画面".into(),
                groups: vec![MkuiGroup {
                    id: "group".into(),
                    name: "电量".into(),
                    visible: true,
                    locked: false,
                    collapsed: false,
                }],
                graphics: vec![MkuiGraphic::Line {
                    id: "g".into(),
                    figure_name: "g01".into(),
                    display_name: "电量条".into(),
                    var_key: Some("battery.bar".into()),
                    group_id: "group".into(),
                    layer: 1,
                    color: 2,
                    line_width: 2,
                    dynamic: true,
                    visible: true,
                    locked: false,
                    start_x: 100,
                    end_x: 800,
                    start_y: 500,
                    end_y: 500,
                }],
            }],
        }
    }

    #[test]
    fn parse_preserves_structured_errors_and_export_does_not_touch_blocked_projects() {
        let root = tempfile::tempdir().unwrap();
        let out = root.path().join("output");
        for (text, code) in [
            ("schema = [", "PROFILE_TOML_SYNTAX"),
            ("schema = 99", "PROFILE_UNSUPPORTED_SCHEMA"),
            (
                "schema = 1\npreset = 'uicrm-legacy'",
                "PROFILE_RECONFIGURE_REQUIRED",
            ),
            (
                "schema = 1\n[flows.main]\nnodes = [{id='n',kind='scale_offset'}]",
                "PROFILE_RECONFIGURE_REQUIRED",
            ),
        ] {
            let d = codegen_parse_profile(text.into(), document(), BTreeMap::new()).unwrap_err();
            assert_eq!(d.code, code);
            let bundle = CodegenBundle {
                profile_toml: text.into(),
                ..Default::default()
            };
            let preview = codegen_preview(document(), bundle.clone(), None).unwrap();
            assert!(preview.files.is_empty());
            assert!(preview.diagnostics.iter().any(|d| d.code == code));
            assert!(
                codegen_export_sources(
                    document(),
                    bundle,
                    out.to_string_lossy().into_owned(),
                    true,
                    None
                )
                .is_err()
            );
            assert!(!out.exists());
        }
        let draft = "schema = 2\nmode='mapping'";
        assert!(codegen_parse_profile(draft.into(), document(), BTreeMap::new()).is_ok());
        let diags = codegen_validate_profile(draft.into(), document(), BTreeMap::new());
        assert!(diags.iter().any(|d| d.code == "PROFILE_MISSING_ROBOT_ID"));
        assert!(diags.iter().any(|d| d.code == "PROFILE_MISSING_SEND"));
    }

    #[test]
    fn preview_bytes_match_both_exports_and_never_clean_the_selected_parent() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let sentinel = dir.join("board.c");
        fs::write(&sentinel, "host").unwrap();
        let bundle = CodegenBundle {
            profile_toml: "schema = 2\ncustom_hooks = true\n".into(),
            code_files: BTreeMap::from([
                (
                    "logic/power.c".into(),
                    "#include \"power.h\"\r\nconst char* unit(void) {return \"V\\n\";}".into(),
                ),
                ("logic/power.h".into(), "const char* unit(void);".into()),
            ]),
            ..Default::default()
        };
        let name = Some("power.mkui".into());
        let preview = codegen_preview(document(), bundle.clone(), name.clone()).unwrap();
        assert!(!preview.files.is_empty(), "{:?}", preview.diagnostics);
        assert!(preview.files["code/logic/power.c"].contains(r#""V\n""#));
        let custom = dir.join("custom/mk_hud_custom.c");
        for (scaffold, created) in [(false, false), (true, true), (false, false), (true, false)] {
            let export = codegen_export_sources(
                document(),
                bundle.clone(),
                dir.to_string_lossy().into_owned(),
                scaffold,
                name.clone(),
            )
            .unwrap();
            assert_eq!(export.custom_scaffold_created, created);
            assert_eq!(export.written_files, preview.output_list);
            assert_eq!(fs::read_to_string(&sentinel).unwrap(), "host");
            for (path, text) in &preview.files {
                assert!(!text.contains('\r') && text.ends_with('\n'), "{path}");
                assert_eq!(
                    fs::read(dir.join("generated").join(path)).unwrap(),
                    text.as_bytes(),
                    "{path}"
                );
            }
            if created {
                fs::write(&custom, "my hooks").unwrap();
            } else if custom.exists() {
                assert_eq!(fs::read_to_string(&custom).unwrap(), "my hooks");
            }
        }
        assert_eq!(fs::read_to_string(custom).unwrap(), "my hooks");
    }

    #[test]
    fn invalid_code_paths_never_create_an_output_directory() {
        let root = tempfile::tempdir().unwrap();
        let out = root.path().join("out");
        for path in ["../x.c", "/x.c", "LOGIC/power.c", "logic/power.c/path.c"] {
            let bundle = CodegenBundle {
                code_files: BTreeMap::from([
                    ("logic/power.c".into(), String::new()),
                    (path.into(), String::new()),
                ]),
                ..Default::default()
            };
            let preview = codegen_preview(document(), bundle.clone(), None).unwrap();
            assert!(preview.files.is_empty());
            assert!(
                preview
                    .diagnostics
                    .iter()
                    .any(|d| d.code == "PROFILE_INVALID_CODE_PATH")
            );
            assert!(
                codegen_export_sources(
                    document(),
                    bundle,
                    out.to_string_lossy().into_owned(),
                    false,
                    None
                )
                .is_err()
            );
            assert!(!out.exists());
        }
    }
    #[test]
    fn cmake_links_only_explicit_targets_and_rejects_bad_names_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let out = root.path().join("cmake");
        let export = |names| {
            codegen_export_cmake(
                out.to_string_lossy().into_owned(),
                "dashboard.mkui".into(),
                "mk_hud".into(),
                names,
                None,
                None,
            )
        };
        assert!(export(vec!["bad;name".into()]).is_err());
        assert!(!out.exists());
        let result = export(vec![
            "Board::Telemetry".into(),
            "lib.1+2".into(),
            "Board::Telemetry".into(),
        ])
        .unwrap();
        let links = result
            .snippet
            .rsplit_once("target_link_libraries(")
            .unwrap()
            .1;
        let args = links
            .split_once(')')
            .unwrap()
            .0
            .split_whitespace()
            .collect::<Vec<_>>();
        assert_eq!(args, ["mk_hud", "INTERFACE", "Board::Telemetry", "lib.1+2"]);
        assert!(
            !export(vec![])
                .unwrap()
                .snippet
                .contains("target_link_libraries(")
        );
    }
}
