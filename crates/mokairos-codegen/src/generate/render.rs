//! MiniJinja 代码渲染与多级基底模板覆写引擎

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use minijinja::{Environment, context};
use serde::Serialize;

use crate::archive::pack::normalize_lf;
use crate::codefile::{parse_c_file, validate_code_paths};
use crate::error::{AppError, AppResult, Diagnostic};
use crate::flow::compile::{call_statement, setter_call};
use crate::flow::{compile_flows, field_expected_type};
use crate::model::{CodegenBundle, MkuiDocument, MkuiFrame, MkuiGraphic};
use crate::profile::{
    CodegenMode, CodegenProfile, FlowValueType, ProfileTextEncoding, TransportKind,
    is_valid_prefix, parse_profile_toml, prepare_profile, resolve_graphic_target_in_frames,
    validate_profile,
};
use crate::protocol::encode::{TextEncoding, encode_figure_with_encoding, encode_text_bytes};
use crate::protocol::validate::preflight_document;

use super::bindings::{Bindings, format_params};
use super::symbols::allocate_unique_enum_suffix;
use super::write::{compute_bundle_hash, ensure_trailing_lf, sync_output_dir};

pub const TEMPLATE_NAMES: &[&str] = &[
    "public_header.h.j2",
    "cpp_wrapper.hpp.j2",
    "layout.h.j2",
    "layout.c.j2",
    "runtime.c.j2",
    "gen.c.j2",
    "bind.cpp.j2",
    "custom_scaffold.c.j2",
];

/// 返回全部官方内置基底 lib 模板（UTF-8 + LF）
pub fn builtin_base_templates() -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    map.insert(
        "public_header.h.j2".into(),
        normalize_lf(include_str!("../../templates/official/public_header.h.j2")),
    );
    map.insert(
        "cpp_wrapper.hpp.j2".into(),
        normalize_lf(include_str!("../../templates/official/cpp_wrapper.hpp.j2")),
    );
    map.insert(
        "layout.h.j2".into(),
        normalize_lf(include_str!("../../templates/official/layout.h.j2")),
    );
    map.insert(
        "layout.c.j2".into(),
        normalize_lf(include_str!("../../templates/official/layout.c.j2")),
    );
    map.insert(
        "runtime.c.j2".into(),
        normalize_lf(include_str!("../../templates/official/runtime.c.j2")),
    );
    map.insert(
        "gen.c.j2".into(),
        normalize_lf(include_str!("../../templates/official/gen.c.j2")),
    );
    map.insert(
        "bind.cpp.j2".into(),
        normalize_lf(include_str!("../../templates/official/bind.cpp.j2")),
    );
    map.insert(
        "custom_scaffold.c.j2".into(),
        normalize_lf(include_str!(
            "../../templates/official/custom_scaffold.c.j2"
        )),
    );
    map
}

/// 合并三层基底模板：CMake/CLI `base_lib_dir` > `.mkui codegen/lib/` > 官方内置
pub fn load_effective_templates(
    bundle_overrides: &BTreeMap<String, String>,
    base_lib_dir: Option<&Path>,
) -> AppResult<BTreeMap<String, String>> {
    let mut effective = builtin_base_templates();
    for (name, content) in bundle_overrides {
        effective.insert(name.clone(), normalize_lf(content));
    }
    if let Some(dir) = base_lib_dir {
        if !dir.exists() {
            return Err(AppError::NotFound(format!(
                "指定的基底 lib 目录不存在: {}",
                dir.display()
            )));
        }
        for name in TEMPLATE_NAMES {
            let p = dir.join(name);
            if p.exists() {
                let raw = fs::read_to_string(&p)?;
                effective.insert((*name).to_string(), normalize_lf(&raw));
            }
        }
    }
    Ok(effective)
}

#[derive(Debug, Clone, Default)]
pub struct GenerateOptions {
    pub mkui_name: String,
    pub profile_override: Option<String>,
    pub base_lib_dir: Option<PathBuf>,
    pub frames_override: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedProject {
    pub prefix: String,
    pub files: BTreeMap<String, String>,
    pub output_list: Vec<String>,
    pub stamp_rel_path: String,
    pub input_hash: String,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Serialize)]
struct FrameRenderItem {
    enum_name: String,
    source_label: String,
    pack_offset: usize,
    pack_count: usize,
    graphic_offset: usize,
    graphic_count: usize,
    layer_mask: u16,
}

#[derive(Debug, Clone, Serialize)]
struct GraphicRenderItem {
    enum_name: String,
    source_label: String,
    figure_name: String,
    kind: String,
    kind_code: u8,
    group_index: u8,
    dynamic_int: u8,
    base_bytes_hex: String,
    bar_sx: i32,
    bar_sy: i32,
    bar_ex: i32,
    bar_ey: i32,
    text_slot: i32,
}

#[derive(Debug, Clone, Serialize)]
struct TextRenderItem {
    bytes_hex: String,
    byte_len: usize,
}

#[derive(Debug, Clone, Serialize)]
struct PackRenderItem {
    sub_cmd_hex: String,
    is_text_int: u8,
    count: usize,
    graphics_list: String,
}

#[derive(Debug, Clone, Serialize)]
struct SimpleBindItem {
    period_ms: u32,
    setter_call: String,
}

#[derive(Debug, Clone, Serialize)]
struct ApiEndpointItem {
    public: bool,
    name: String,
    group: String,
    c_param_sig: String,
    body_call: String,
}

#[derive(Debug, Clone, Serialize)]
struct ApiFlowFnItem {
    name: String,
    group: String,
    public: bool,
    c_param_sig: String,
    body_lines: Vec<String>,
}

fn graphic_kind_meta(g: &MkuiGraphic) -> (&'static str, u8, i32, i32, i32, i32) {
    match g {
        MkuiGraphic::Line {
            start_x,
            start_y,
            end_x,
            end_y,
            ..
        } => ("line", 0, *start_x, *start_y, *end_x, *end_y),
        MkuiGraphic::Rect {
            start_x,
            start_y,
            end_x,
            end_y,
            ..
        } => ("rect", 1, *start_x, *start_y, *end_x, *end_y),
        MkuiGraphic::Circle { .. } => ("circle", 2, 0, 0, 0, 0),
        MkuiGraphic::Ellipse { .. } => ("ellipse", 3, 0, 0, 0, 0),
        MkuiGraphic::Arc { .. } => ("arc", 4, 0, 0, 0, 0),
        MkuiGraphic::Float { .. } => ("float", 5, 0, 0, 0, 0),
        MkuiGraphic::Int { .. } => ("int", 6, 0, 0, 0, 0),
        MkuiGraphic::Text { .. } => ("text", 7, 0, 0, 0, 0),
    }
}

fn format_c_hex_bytes(bytes: &[u8]) -> String {
    bytes
        .chunks(15)
        .map(|row| {
            row.iter()
                .map(|b| format!("0x{b:02X}u"))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .collect::<Vec<_>>()
        .join(",\n        ")
}

fn comment_text(text: &str) -> String {
    text.replace(['\r', '\n', '\0'], " ")
        .replace("/*", "/ *")
        .replace("*/", "* /")
}

fn select_frames<'a>(doc: &'a MkuiDocument, profile: &CodegenProfile) -> Vec<&'a MkuiFrame> {
    let filter = &profile.frames;
    if filter.is_empty() {
        return doc.frames.iter().collect();
    }
    doc.frames
        .iter()
        .filter(|f| filter.iter().any(|k| k == &f.id || k == &f.name))
        .collect()
}

fn blocked_project(prefix: String, diagnostics: Vec<Diagnostic>) -> GeneratedProject {
    GeneratedProject {
        prefix,
        files: BTreeMap::new(),
        output_list: Vec::new(),
        stamp_rel_path: String::new(),
        input_hash: String::new(),
        diagnostics,
    }
}

/// 渲染完整 C/C++ 项目文件（Studio 预览、CLI 生成与直接导出共用此入口）
pub fn render_project(
    doc: &MkuiDocument,
    bundle: &CodegenBundle,
    options: &GenerateOptions,
) -> AppResult<GeneratedProject> {
    let profile_text = options
        .profile_override
        .as_deref()
        .unwrap_or(&bundle.profile_toml);
    let effective_profile_str = if profile_text.trim().is_empty() {
        crate::profile::default_profile_toml()
    } else {
        profile_text.to_string()
    };

    let mut profile = match prepare_profile(&effective_profile_str, doc, &bundle.code_files) {
        Ok(profile) => profile,
        Err(d) => return Ok(blocked_project(String::new(), vec![d])),
    };
    if let Some(frames) = &options.frames_override {
        profile.frames.clone_from(frames);
    }
    let prefix = profile.prefix.clone();
    let prefix_upper = prefix.to_ascii_uppercase();

    // 1. 收集协议预检 + 配置校验诊断
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let preflight = preflight_document(doc);
    for issue in preflight.issues {
        let mut d = if issue.severity == "error" {
            Diagnostic::error(issue.code, "", issue.message)
        } else {
            Diagnostic::warn(issue.code, "", issue.message)
        };
        d.detail = issue.detail;
        d.frame_id = issue.frame_id.clone();
        d.graphic_id = issue.graphic_id.clone();
        if let Some(fid) = &issue.frame_id {
            d.location = format!("frame[{fid}]");
        }
        diagnostics.push(d);
    }
    diagnostics.extend(validate_profile(&profile, doc));

    // 2. 解析 codegen/code/* 用户代码文件并抽取可连线函数
    diagnostics.extend(validate_code_paths(&bundle.code_files));
    let mut all_code_functions = BTreeMap::new();
    for (path, content) in &bundle.code_files {
        if path.ends_with(".c") {
            let parsed = parse_c_file(path, content, &prefix);
            diagnostics.extend(parsed.diagnostics);
            all_code_functions.insert(path.clone(), parsed.functions);
        }
    }

    // 3. 构建画面、图元与按组分包表
    let selected_frames = select_frames(doc, &profile);
    let text_encoding = match profile.text_encoding {
        ProfileTextEncoding::Utf8 => TextEncoding::Utf8,
        ProfileTextEncoding::Utf16le => TextEncoding::Utf16Le,
    };

    let mut used_frame_enums = HashSet::from(["COUNT".to_owned()]);
    let mut used_graphic_enums = HashSet::from(["COUNT".to_owned()]);
    let mut frame_items = Vec::new();
    let mut graphic_items = Vec::new();
    let mut text_items = Vec::new();
    let mut pack_items = Vec::new();

    // 图元 ID 仅在所属画面内唯一。
    let mut graphic_enum_map: HashMap<String, String> = HashMap::new();

    for frame in &selected_frames {
        let mut graphic_index_map = HashMap::new();
        let f_suffix = allocate_unique_enum_suffix(&frame.name, &frame.id, &mut used_frame_enums);
        let f_enum = format!("{prefix_upper}_FRAME_{f_suffix}");

        let graphic_offset = graphic_items.len();
        let pack_offset = pack_items.len();
        let mut layer_mask: u16 = 0;

        // 按组顺序分配本画面内的图元与组下标
        let mut group_order: Vec<String> = frame.groups.iter().map(|g| g.id.clone()).collect();
        let mut group_idx_map: HashMap<String, usize> = group_order
            .iter()
            .enumerate()
            .map(|(i, id)| (id.clone(), i))
            .collect();

        for g in &frame.graphics {
            if !group_idx_map.contains_key(g.group_id()) {
                let idx = group_order.len();
                group_order.push(g.group_id().to_string());
                group_idx_map.insert(g.group_id().to_string(), idx);
            }
        }

        for g in &frame.graphics {
            let g_idx = graphic_items.len();
            let g_suffix = allocate_unique_enum_suffix(
                g.var_key().unwrap_or_else(|| g.figure_name()),
                g.id(),
                &mut used_graphic_enums,
            );
            let g_enum = format!("{prefix_upper}_G_{g_suffix}");

            graphic_index_map.insert(g.id(), g_idx);
            let target_key = format!("{}:{}", frame.id, g.id());
            if graphic_enum_map
                .insert(target_key.clone(), g_enum.clone())
                .is_some()
            {
                diagnostics.push(Diagnostic::error(
                    "FLOW_UNKNOWN_SINK_TARGET",
                    &target_key,
                    "画面与图元 ID 不能唯一定位目标",
                ));
            }

            let layer = g.layer();
            if layer < 10 {
                layer_mask |= 1u16 << layer;
            }

            let (kind, kind_code, bar_sx, bar_sy, bar_ex, bar_ey) = graphic_kind_meta(g);
            let base_bytes = encode_figure_with_encoding(g, 0, text_encoding);

            let text_slot = if let MkuiGraphic::Text { text, .. } = g {
                let slot_idx = text_items.len();
                let (encoded, byte_len) = encode_text_bytes(text, text_encoding);
                text_items.push(TextRenderItem {
                    bytes_hex: format_c_hex_bytes(&encoded),
                    byte_len,
                });
                slot_idx as i32
            } else {
                -1
            };

            let grp_idx = (*group_idx_map.get(g.group_id()).unwrap_or(&0)).min(255) as u8;
            graphic_items.push(GraphicRenderItem {
                enum_name: g_enum,
                source_label: comment_text(&format!(
                    "{} / {} · {} ({})",
                    frame.name,
                    g.display_name(),
                    g.var_key().unwrap_or_else(|| g.figure_name()),
                    g.figure_name(),
                )),
                figure_name: comment_text(g.figure_name()),
                kind: kind.to_string(),
                kind_code,
                group_index: grp_idx,
                dynamic_int: if g.dynamic() { 1 } else { 0 },
                base_bytes_hex: format_c_hex_bytes(&base_bytes),
                bar_sx,
                bar_sy,
                bar_ex,
                bar_ey,
                text_slot,
            });
        }

        // 按组打包成初始化/删除包索引
        // 先定位本画面内按组排列的图元索引
        let mut by_group: BTreeMap<usize, Vec<&MkuiGraphic>> = BTreeMap::new();
        for g in &frame.graphics {
            let gi = *group_idx_map.get(g.group_id()).unwrap_or(&0);
            by_group.entry(gi).or_default().push(g);
        }
        // 与 pack_frame_by_group 一致，记录每个包引用的全局 graphic index
        for (_gi, items) in by_group {
            for txt in items.iter().copied().filter(|x| x.is_text()) {
                let idx = graphic_index_map[txt.id()];
                pack_items.push(PackRenderItem {
                    sub_cmd_hex: "0110".to_string(),
                    is_text_int: 1,
                    count: 1,
                    graphics_list: format!("{idx}u, 0u, 0u, 0u, 0u, 0u, 0u"),
                });
            }
            let shapes: Vec<&MkuiGraphic> = items.into_iter().filter(|x| !x.is_text()).collect();
            for chunk in shapes.chunks(7) {
                let (sub_cmd, _) = crate::protocol::encode::choose_shape_sub_cmd(chunk.len());
                let mut arr = [0usize; 7];
                for (slot, sg) in chunk.iter().enumerate() {
                    arr[slot] = graphic_index_map[sg.id()];
                }
                let list_str = arr
                    .iter()
                    .map(|x| format!("{x}u"))
                    .collect::<Vec<_>>()
                    .join(", ");
                pack_items.push(PackRenderItem {
                    sub_cmd_hex: format!("{sub_cmd:04X}"),
                    is_text_int: 0,
                    count: chunk.len(),
                    graphics_list: list_str,
                });
            }
        }

        frame_items.push(FrameRenderItem {
            enum_name: f_enum,
            source_label: comment_text(&frame.name),
            pack_offset,
            pack_count: pack_items.len() - pack_offset,
            graphic_offset,
            graphic_count: graphic_items.len() - graphic_offset,
            layer_mask,
        });
    }

    let start_frame_index = profile
        .start_frame
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|key| {
            selected_frames
                .iter()
                .position(|f| f.id == key || f.name == key)
        })
        .or_else(|| {
            selected_frames
                .iter()
                .position(|f| f.id == doc.active_frame_id)
        })
        .unwrap_or(0);

    // 4. 业务图只登记实际用到的函数；参数错误与配置错误一次返回。
    let mut bindings = Bindings::default();
    let symbol_getter_map = bindings.business_symbols(&profile);
    let compiled_flows = compile_flows(
        &profile,
        doc,
        &all_code_functions,
        &graphic_enum_map,
        &symbol_getter_map,
    );
    diagnostics.extend(compiled_flows.diagnostics);
    if diagnostics.iter().any(Diagnostic::is_error) {
        return Ok(blocked_project(prefix, diagnostics));
    }
    bindings.declare_code_functions(&profile, &all_code_functions);
    bindings.runtime_calls(&profile);

    // 5. 直接绑定保留独立周期，不复制到业务图。
    let mut simple_binds = Vec::new();
    for (idx, b) in profile.bind.iter().enumerate() {
        let (frame, g, field) = resolve_graphic_target_in_frames(doc, &profile.frames, &b.target)
            .expect("validated direct binding");
        let g_enum = &graphic_enum_map[&format!("{}:{}", frame.id, g.id())];
        let ret = field_expected_type(field, g);
        let read_expr = bindings.read_value(
            &b.source,
            &format!("{prefix}__bind_val_{idx}"),
            &ret.c_type(&prefix),
        );
        let period_ms = b.period_ms.unwrap_or(0);
        let indent = if period_ms > 0 { 12 } else { 8 };
        simple_binds.push(SimpleBindItem {
            period_ms,
            setter_call: setter_call(&prefix, g_enum, g, field, &read_expr, "", indent),
        });
    }

    // 6. [[api]] 编译
    let mut api_endpoints = Vec::new();
    for ep in &profile.api {
        let (frame, g, field) = resolve_graphic_target_in_frames(doc, &profile.frames, &ep.target)
            .expect("validated API binding");
        let g_enum = &graphic_enum_map[&format!("{}:{}", frame.id, g.id())];
        let head = format!("int {prefix}_{}", ep.name);
        let (c_param_sig, body_call) = match ep.value_type {
            FlowValueType::Text => (
                format_params(&head, &["const char* utf8".into(), "size_t len".into()]),
                call_statement(
                    &format!("return {prefix}__set_text"),
                    &[g_enum.as_str(), "utf8", "len"],
                    4,
                ),
            ),
            other => (
                format_params(&head, &[format!("{} value", other.c_type(&prefix))]),
                setter_call(&prefix, g_enum, g, field, "value", "return ", 4),
            ),
        };
        api_endpoints.push(ApiEndpointItem {
            public: ep.public,
            name: ep.name.clone(),
            group: comment_text(&ep.group),
            c_param_sig,
            body_call,
        });
    }

    let api_flow_fns: Vec<ApiFlowFnItem> = compiled_flows
        .api_functions
        .into_iter()
        .map(|f| {
            let params: Vec<_> = f
                .params
                .iter()
                .map(|(n, t)| format!("{} {n}", t.c_type(&prefix)))
                .collect();
            let c_param_sig = format_params(&format!("int {prefix}_{}", f.name), &params);
            ApiFlowFnItem {
                name: f.name,
                group: comment_text(&f.group),
                public: f.public,
                c_param_sig,
                body_lines: f.body_lines,
            }
        })
        .collect();

    // 8. MiniJinja 渲染
    let templates =
        load_effective_templates(&bundle.lib_overrides, options.base_lib_dir.as_deref())?;
    let mut env = Environment::new();
    env.set_trim_blocks(true);
    for (name, body) in templates {
        env.add_template_owned(name, body)?;
    }

    let fig_array_len = graphic_items.len().max(1);
    let text_array_len = text_items.len().max(1);
    let pack_array_len = pack_items.len().max(1);
    let frame_array_len = frame_items.len().max(1);

    let ctx = context! {
        cli_version => env!("CARGO_PKG_VERSION"),
        mkui_name => comment_text(if options.mkui_name.is_empty() { "design.mkui" } else { &options.mkui_name }),
        prefix => prefix,
        prefix_upper => prefix_upper,
        is_api_mode => profile.mode == CodegenMode::Api,
        is_payload_mode => profile.transport.kind == TransportKind::Payload,
        is_frame_mode => profile.transport.kind == TransportKind::Frame,
        max_frame => profile.transport.max_frame,
        min_interval_ms => profile.runtime.min_interval_ms,
        clear_layers_int => if profile.runtime.clear_layers_on_start { 1 } else { 0 },
        custom_hooks => profile.custom_hooks,
        custom_hooks_int => if profile.custom_hooks { 1 } else { 0 },
        text_utf16_int => if profile.text_encoding == ProfileTextEncoding::Utf16le { 1 } else { 0 },
        start_frame_index => start_frame_index,
        frame_count => frame_items.len(),
        graphic_count => graphic_items.len(),
        text_count => text_items.len(),
        pack_count => pack_items.len(),
        fig_array_len => fig_array_len,
        text_array_len => text_array_len,
        pack_array_len => pack_array_len,
        frame_array_len => frame_array_len,
        frames => frame_items,
        graphics => graphic_items,
        text_items => text_items,
        packs => pack_items,
        bindings => bindings,
        rt => bindings.runtime,
        has_now_ms => bindings.runtime.contains_key("now_ms"),
        has_custom_crc8 => bindings.runtime.contains_key("crc8"),
        has_custom_crc16 => bindings.runtime.contains_key("crc16"),
        has_custom_seq => bindings.runtime.contains_key("next_seq"),
        mapping_flow_lines => compiled_flows.mapping_sync_lines,
        simple_binds => simple_binds,
        api_endpoints => api_endpoints,
        api_flow_fns => api_flow_fns,
    };

    let mut files = BTreeMap::new();
    let mut mappings = vec![
        (format!("include/{prefix}.h"), "public_header.h.j2"),
        (format!("src/core/{prefix}_layout.h"), "layout.h.j2"),
        (format!("src/core/{prefix}_layout.c"), "layout.c.j2"),
        (format!("src/core/{prefix}_runtime.c"), "runtime.c.j2"),
        (format!("src/integration/{prefix}_gen.c"), "gen.c.j2"),
    ];
    if profile.cpp_wrapper {
        mappings.push((format!("include/{prefix}.hpp"), "cpp_wrapper.hpp.j2"));
    }
    if bindings.has_cpp() {
        mappings.push((format!("src/integration/{prefix}_bind.cpp"), "bind.cpp.j2"));
    }
    for (out_rel, tpl_name) in mappings {
        let rendered = env.get_template(tpl_name)?.render(&ctx)?;
        files.insert(out_rel, ensure_trailing_lf(normalize_lf(&rendered)));
    }
    for (path, content) in &bundle.code_files {
        files.insert(
            format!("code/{path}"),
            ensure_trailing_lf(normalize_lf(content)),
        );
    }

    let output_list: Vec<String> = files.keys().cloned().collect();
    let doc_bytes = rmp_serde::to_vec_named(doc)?;
    let input_hash = compute_bundle_hash(
        &doc_bytes,
        &effective_profile_str,
        &bundle.code_files,
        &bundle.lib_overrides,
        &profile.frames,
    );
    let stamp_rel_path = format!("{prefix}.stamp");

    Ok(GeneratedProject {
        prefix,
        files,
        output_list,
        stamp_rel_path,
        input_hash,
        diagnostics,
    })
}

/// 仅在目标文件不存在时生成 custom/ 骨架，已存在时绝对不触碰
pub fn scaffold_custom_dir(
    bundle: &CodegenBundle,
    profile_override: Option<&str>,
    base_lib_dir: Option<&Path>,
    custom_dir: &Path,
) -> AppResult<(PathBuf, bool)> {
    let profile_text = profile_override.unwrap_or(&bundle.profile_toml);
    let effective_profile_str = if profile_text.trim().is_empty() {
        crate::profile::default_profile_toml()
    } else {
        profile_text.to_string()
    };
    let profile = parse_profile_toml(&effective_profile_str)
        .map_err(|d| AppError::Profile(d.format_cli("profile.toml")))?;
    let prefix = profile.prefix;
    if !is_valid_prefix(&prefix) {
        return Err(AppError::Profile(format!("无效的生成符号前缀：{prefix}")));
    }

    let templates = load_effective_templates(&bundle.lib_overrides, base_lib_dir)?;
    let mut env = Environment::new();
    env.add_template_owned(
        "custom_scaffold.c.j2".to_string(),
        templates["custom_scaffold.c.j2"].clone(),
    )?;
    let rendered = env
        .get_template("custom_scaffold.c.j2")?
        .render(context! { prefix => prefix })?;

    super::write::reject_link(custom_dir)?;
    fs::create_dir_all(custom_dir)?;
    let dest = custom_dir.join(format!("{prefix}_custom.c"));
    use std::io::Write;
    let mut file = match fs::File::create_new(&dest) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => return Ok((dest, false)),
        Err(err) => return Err(err.into()),
    };
    file.write_all(ensure_trailing_lf(normalize_lf(&rendered)).as_bytes())?;
    Ok((dest, true))
}

/// 将渲染好的生成项目落盘（可指定 stamp 文件）
pub fn write_generated_to_dir(
    generated: &GeneratedProject,
    out_dir: &Path,
    stamp_path: Option<&Path>,
) -> AppResult<Vec<PathBuf>> {
    if let Some(d) = generated.diagnostics.iter().find(|d| d.is_error()) {
        return Err(AppError::Codegen(d.format_cli("profile.toml")));
    }
    let stamp_pair = stamp_path.map(|p| (p, generated.input_hash.as_str()));
    sync_output_dir(out_dir, &generated.files, stamp_pair)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MkuiFrame, MkuiGroup};
    use crate::profile::{FlowEdge, FlowGraph, FlowNode, get_preset};

    fn sample_doc() -> MkuiDocument {
        MkuiDocument {
            schema_version: 1,
            project_id: "p_demo".into(),
            name: "DemoHUD".into(),
            description: "".into(),
            robot_role: "infantry_3".into(),
            active_frame_id: "f1".into(),
            frames: vec![MkuiFrame {
                id: "f1".into(),
                name: "战斗画面".into(),
                groups: vec![MkuiGroup {
                    id: "g1".into(),
                    name: "Battery".into(),
                    visible: true,
                    locked: false,
                    collapsed: false,
                }],
                graphics: vec![
                    MkuiGraphic::Line {
                        id: "bar1".into(),
                        figure_name: "BAR".into(),
                        display_name: "电容条".into(),
                        var_key: Some("battery.bar".into()),
                        group_id: "g1".into(),
                        layer: 1,
                        color: 2,
                        line_width: 12,
                        dynamic: true,
                        visible: true,
                        locked: false,
                        start_x: 700,
                        start_y: 200,
                        end_x: 1200,
                        end_y: 200,
                    },
                    MkuiGraphic::Float {
                        id: "num1".into(),
                        figure_name: "PCT".into(),
                        display_name: "电容电压".into(),
                        var_key: Some("battery.pct".into()),
                        group_id: "g1".into(),
                        layer: 1,
                        color: 8,
                        line_width: 2,
                        dynamic: true,
                        visible: true,
                        locked: false,
                        x: 700,
                        y: 240,
                        font_size: 20,
                        value: 24.0,
                    },
                ],
            }],
            created_at: "".into(),
            updated_at: "".into(),
        }
    }

    #[test]
    fn deterministic_generation_produces_byte_identical_files() {
        let doc = sample_doc();
        let mut profile = get_preset("generic-c").unwrap().profile;
        profile.flows.insert(
            "battery".into(),
            FlowGraph {
                nodes: vec![
                    FlowNode {
                        id: "entry".into(),
                        kind: "api_entry".into(),
                        node_ref: None,
                        label: None,
                        params: serde_json::json!({
                            "name": "update_battery",
                            "group": "power",
                            "public": true,
                            "args": [{ "name": "pct", "type": "float" }]
                        }),
                        position: None,
                    },
                    FlowNode {
                        id: "col".into(),
                        kind: "code_fn".into(),
                        node_ref: Some("battery_color".into()),
                        label: None,
                        params: serde_json::json!({"file": "logic/power.c"}),
                        position: None,
                    },
                    FlowNode {
                        id: "sink_bar".into(),
                        kind: "graphic_sink".into(),
                        node_ref: Some("battery.bar.percent".into()),
                        label: None,
                        params: serde_json::json!({
                            "frameId": "f1", "graphicId": "bar1", "field": "percent"
                        }),
                        position: None,
                    },
                    FlowNode {
                        id: "sink_col".into(),
                        kind: "graphic_sink".into(),
                        node_ref: Some("battery.bar.color".into()),
                        label: None,
                        params: serde_json::json!({
                            "frameId": "f1", "graphicId": "bar1", "field": "color"
                        }),
                        position: None,
                    },
                ],
                edges: vec![
                    FlowEdge {
                        id: None,
                        from: "entry.pct".into(),
                        to: "sink_bar.in".into(),
                    },
                    FlowEdge {
                        id: None,
                        from: "entry.pct".into(),
                        to: "col.percent".into(),
                    },
                    FlowEdge {
                        id: None,
                        from: "col.out".into(),
                        to: "sink_col.in".into(),
                    },
                ],
                layout: BTreeMap::new(),
            },
        );
        let code = r#"#include "mk_hud.h"
// 电量颜色
mk_hud_color_t battery_color(float percent) {
    return percent > 0.5f ? MK_HUD_COLOR_GREEN : MK_HUD_COLOR_PINK;
}
const char* unused_label(void) { return "a\nb"; }"#;
        let bundle = CodegenBundle {
            profile_toml: toml::to_string(&profile).unwrap(),
            code_files: BTreeMap::from([
                ("logic/power.c".into(), code.replace('\n', "\r\n")),
                ("logic/power.h".into(), "#pragma once".into()),
            ]),
            lib_overrides: BTreeMap::new(),
        };
        let opts = GenerateOptions {
            mkui_name: "hero.mkui".into(),
            ..Default::default()
        };

        let gen1 = render_project(&doc, &bundle, &opts).unwrap();
        let gen2 = render_project(&doc, &bundle, &opts).unwrap();
        assert_eq!(gen1.files, gen2.files);
        assert_eq!(gen1.input_hash, gen2.input_hash);
        assert!(
            gen1.diagnostics.iter().all(|d| !d.is_error()),
            "{:?}",
            gen1.diagnostics
        );
        assert!(gen1.files["include/mk_hud.h"].contains("mk_hud_update_battery(float pct)"));
        assert!(!gen1.files.contains_key("include/mk_hud.hpp"));
        assert!(!gen1.files.contains_key("src/integration/mk_hud_bind.cpp"));
        assert_eq!(gen1.files["code/logic/power.c"], format!("{code}\n"));
        assert_eq!(gen1.files["code/logic/power.h"], "#pragma once\n");
        let generated = &gen1.files["src/integration/mk_hud_gen.c"];
        assert_eq!(
            generated
                .matches("extern mk_hud_color_t battery_color(float percent);")
                .count(),
            1
        );
        assert!(!generated.contains("unused_label"));
        assert!(!generated.contains("MK_HUD_COLOR_PINK"));
        let runtime = &gen1.files["src/core/mk_hud_runtime.c"];
        assert!(
            !runtime.contains("frame_buf")
                && !runtime.contains("g_seq")
                && !runtime.contains("CRC8_TAB")
        );
        let dir = tempfile::tempdir().unwrap();
        write_generated_to_dir(&gen1, dir.path(), None).unwrap();
        for (name, text) in &gen1.files {
            assert!(text.ends_with('\n') && !text.contains('\r'), "{name}");
            assert_eq!(fs::read(dir.path().join(name)).unwrap(), text.as_bytes());
        }
        let filtered = render_project(
            &doc,
            &bundle,
            &GenerateOptions {
                frames_override: Some(vec!["outside".into()]),
                ..opts
            },
        )
        .unwrap();
        assert!(filtered.files.is_empty());
        assert!(
            filtered
                .diagnostics
                .iter()
                .any(|d| d.code == "FLOW_UNKNOWN_SINK_TARGET")
        );
    }

    #[test]
    fn comments_and_layout_rows_preserve_long_text_and_unique_enum_names() {
        let mut doc = sample_doc();
        let frame = &mut doc.frames[0];
        frame.name = "界面\n*/ 主页".into();
        for index in 0..23 {
            frame.graphics.push(MkuiGraphic::Text {
                id: format!("txt_{index}"),
                figure_name: format!("T{index:02}"),
                display_name: "文本".into(),
                var_key: Some(if index == 0 {
                    "count".into()
                } else {
                    format!("t_{index}")
                }),
                group_id: "g1".into(),
                layer: 2,
                color: 3,
                line_width: 1,
                dynamic: true,
                visible: true,
                locked: false,
                x: 10,
                y: 10,
                font_size: 12,
                text: "123456789012345678901234567890".into(),
            });
        }
        let project =
            render_project(&doc, &CodegenBundle::default(), &GenerateOptions::default()).unwrap();
        assert!(
            project.diagnostics.iter().all(|d| !d.is_error()),
            "{:?}",
            project.diagnostics
        );
        let header = &project.files["include/mk_hud.h"];
        assert!(header.contains("/* 界面 * / 主页 / 电容条 · battery.bar (BAR) */"));
        assert_eq!(header.matches("MK_HUD_G_COUNT =").count(), 1);
        assert!(header.contains("MK_HUD_G_COUNT_"));
        let layout = &project.files["src/core/mk_hud_layout.c"];
        let kinds = layout
            .split("mk_hud_fig_kind[25] = {\n")
            .nth(1)
            .unwrap()
            .split("};")
            .next()
            .unwrap();
        assert_eq!(
            kinds
                .lines()
                .map(|s| s.matches("u,").count())
                .collect::<Vec<_>>(),
            [12, 12, 1]
        );
        let bytes = layout
            .split("mk_hud_text_init[23][30] = {")
            .nth(1)
            .unwrap()
            .split("};")
            .next()
            .unwrap();
        assert_eq!(bytes.matches("0x").count(), 23 * 30);
        assert!(bytes.lines().all(|s| s.matches("0x").count() <= 15));
    }

    #[test]
    fn cpp_counting_bridge_converts_once_and_preserves_argument_order() {
        let bundle = CodegenBundle {
            profile_toml: r#"schema = 2
mode = "mapping"
cpp_wrapper = true
[[symbols]]
id = "unused"
type = "float"
ref = {lang = "cpp", include = "unused.hpp", call = {callee = "Read", args = []}}
[runtime]
robot_id = {lang = "cpp", include = "board.hpp", call = {callee = "::board::Id", args = []}}
[transport]
kind = "payload"
[transport.send]
lang = "cpp"
include = "board.hpp"
[transport.send.call]
callee = "::board::link->Transmit"
result = "payload_plus_9"
args = [
    {name = "n", type = "size_t", source = "len"},
    {name = "cmd", type = "uint16_t", source = "cmd_id"},
    {name = "payload", type = "const void*", source = "data"}
]
"#
            .into(),
            ..Default::default()
        };
        let project = render_project(&sample_doc(), &bundle, &GenerateOptions::default()).unwrap();
        assert!(
            project.diagnostics.iter().all(|d| !d.is_error()),
            "{:?}",
            project.diagnostics
        );
        assert!(project.files.contains_key("include/mk_hud.hpp"));
        let bridge = &project.files["src/integration/mk_hud_bind.cpp"];
        assert!(!bridge.contains("unused.hpp"));
        assert_eq!(bridge.matches("#include \"board.hpp\"").count(), 1);
        assert_eq!(bridge.matches("Transmit(").count(), 1);
        let compact = bridge.split_whitespace().collect::<String>();
        assert!(compact.contains("Transmit(len,cmd_id,static_cast<constvoid*>(data))"));
        assert!(bridge.contains("ret == (int64_t)len + 9"));
        let integration = &project.files["src/integration/mk_hud_gen.c"];
        assert!(integration.contains("return mk_hud__bind_send(cmd_id, data, len);"));
        assert!(!integration.contains("ret =="));
    }

    #[test]
    fn blocked_inputs_never_replace_an_existing_output() {
        let dir = tempfile::tempdir().unwrap();
        let sentinel = dir.path().join("old.c");
        fs::write(&sentinel, "saved").unwrap();
        for (toml, path, expected) in [
            ("schema = 42", "a.c", "PROFILE_UNSUPPORTED_SCHEMA"),
            ("schema = [", "a.c", "PROFILE_TOML_SYNTAX"),
            ("schema = 2", "../x.c", "PROFILE_INVALID_CODE_PATH"),
            ("schema = 2", "/x.c", "PROFILE_INVALID_CODE_PATH"),
            ("schema = 2", "A.c", "PROFILE_INVALID_CODE_PATH"),
        ] {
            let bundle = CodegenBundle {
                profile_toml: toml.into(),
                code_files: BTreeMap::from([
                    ("a.c".into(), String::new()),
                    (path.into(), String::new()),
                ]),
                ..Default::default()
            };
            let result =
                render_project(&sample_doc(), &bundle, &GenerateOptions::default()).unwrap();
            assert!(result.files.is_empty() && result.output_list.is_empty());
            assert!(result.diagnostics.iter().any(|d| d.code == expected));
            assert!(write_generated_to_dir(&result, dir.path(), None).is_err());
            assert_eq!(fs::read_to_string(&sentinel).unwrap(), "saved");
        }
    }
}
