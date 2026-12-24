//! `codegen/profile.toml` 规则、命名、Namespace 与编译陷阱校验器

use std::collections::{BTreeMap, HashSet};

use crate::error::Diagnostic;
use crate::model::{CodegenBundle, MkuiDocument, MkuiFrame, MkuiGraphic};

use super::calls::{Slot, validate_call};

use super::{CodegenMode, CodegenProfile, ModeOrRef, SymbolLang, SymbolRef, TransportKind};

const RESERVED_PREFIXES: &[&str] = &["ui", "crc", "protocol", "frame", "referee"];
const AMBIGUOUS_INCLUDES: &[&str] = &["protocol.h", "crc.h"];

/// C11 / C++20 共用的标识符不能取任一语言的关键字。
pub fn is_valid_c_ident(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !matches!(
            s,
            "alignas"
                | "alignof"
                | "and"
                | "and_eq"
                | "asm"
                | "auto"
                | "bitand"
                | "bitor"
                | "bool"
                | "break"
                | "case"
                | "catch"
                | "char"
                | "char8_t"
                | "char16_t"
                | "char32_t"
                | "class"
                | "compl"
                | "concept"
                | "const"
                | "consteval"
                | "constexpr"
                | "constinit"
                | "const_cast"
                | "continue"
                | "co_await"
                | "co_return"
                | "co_yield"
                | "decltype"
                | "default"
                | "delete"
                | "do"
                | "double"
                | "dynamic_cast"
                | "else"
                | "enum"
                | "explicit"
                | "export"
                | "extern"
                | "false"
                | "float"
                | "for"
                | "friend"
                | "goto"
                | "if"
                | "inline"
                | "int"
                | "long"
                | "mutable"
                | "namespace"
                | "new"
                | "noexcept"
                | "not"
                | "not_eq"
                | "nullptr"
                | "operator"
                | "or"
                | "or_eq"
                | "private"
                | "protected"
                | "public"
                | "register"
                | "reinterpret_cast"
                | "requires"
                | "restrict"
                | "return"
                | "short"
                | "signed"
                | "sizeof"
                | "static"
                | "static_assert"
                | "static_cast"
                | "struct"
                | "switch"
                | "template"
                | "this"
                | "thread_local"
                | "throw"
                | "true"
                | "try"
                | "typedef"
                | "typeid"
                | "typename"
                | "union"
                | "unsigned"
                | "using"
                | "virtual"
                | "void"
                | "volatile"
                | "wchar_t"
                | "while"
                | "xor"
                | "xor_eq"
                | "_Alignas"
                | "_Alignof"
                | "_Atomic"
                | "_Bool"
                | "_Complex"
                | "_Generic"
                | "_Imaginary"
                | "_Noreturn"
                | "_Static_assert"
                | "_Thread_local"
        )
}

pub fn is_reserved_api_name(suffix: &str) -> bool {
    suffix.starts_with('_')
        || matches!(
            suffix,
            "init"
                | "poll"
                | "poll_auto"
                | "select_frame"
                | "request_redraw"
                | "is_ready"
                | "robot_id"
                | "set_visible"
                | "frame_t"
                | "graphic_t"
                | "tx_t"
                | "poll_t"
                | "color_t"
                | "port_t"
                | "custom_on_session_start"
                | "custom_on_tick"
                | "custom_on_frame_ready"
        )
}

fn valid_segment(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.+-".contains(&b))
}

pub fn validate_libraries(libraries: &[String]) -> Result<Vec<String>, Diagnostic> {
    let mut seen = HashSet::new();
    let mut unique = Vec::new();
    for (i, lib) in libraries.iter().enumerate() {
        if !lib.split("::").all(valid_segment) {
            return Err(Diagnostic::error(
                "PROFILE_INVALID_LIBRARY",
                format!("codegen/profile.toml:libraries[{i}]"),
                format!("无效 CMake 目标 `{lib}`，仅允许字母数字、_ . + - 与分段符 ::"),
            ));
        }
        if seen.insert(lib) {
            unique.push(lib.clone());
        }
    }
    Ok(unique)
}

/// 校验 C/C++ 限定名（可带前导 `::`）
pub fn is_valid_cpp_qualified(s: &str) -> bool {
    let body = s.strip_prefix("::").unwrap_or(s);
    if body.is_empty() {
        return false;
    }
    body.split("::").all(is_valid_c_ident)
}

/// 校验 prefix 合法性
pub fn is_valid_prefix(prefix: &str) -> bool {
    if prefix.is_empty() || prefix.len() > 24 {
        return false;
    }
    let mut chars = prefix.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_lowercase() {
        return false;
    }
    if !chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return false;
    }
    if prefix.starts_with("ui_") || RESERVED_PREFIXES.contains(&prefix) {
        return false;
    }
    true
}

/// 直接绑定与旧版引用没有图元 ID；只在指定范围内唯一时解析，禁止猜测首项。
pub fn resolve_graphic_target_in_frames<'a>(
    doc: &'a MkuiDocument,
    frames: &[String],
    target: &'a str,
) -> Option<(&'a MkuiFrame, &'a MkuiGraphic, &'a str)> {
    let (key, field) = target.rsplit_once('.')?;
    if key.is_empty() || field.is_empty() {
        return None;
    }
    let mut found = None;
    for frame in &doc.frames {
        if !frames.is_empty() && !frames.contains(&frame.id) && !frames.contains(&frame.name) {
            continue;
        }
        for g in &frame.graphics {
            if g.var_key() == Some(key) || g.figure_name() == key {
                if found.is_some() {
                    return None;
                }
                found = Some((frame, g, field));
            }
        }
    }
    found
}

pub fn validate_field_for_graphic(graphic: &MkuiGraphic, field: &str) -> bool {
    match field {
        "color" | "visible" => true,
        "value" => matches!(graphic, MkuiGraphic::Float { .. } | MkuiGraphic::Int { .. }),
        "percent" => matches!(graphic, MkuiGraphic::Line { .. } | MkuiGraphic::Rect { .. }),
        "text" => matches!(graphic, MkuiGraphic::Text { .. }),
        "x" | "y" => true,
        "end_x" | "end_y" => matches!(
            graphic,
            MkuiGraphic::Line { .. }
                | MkuiGraphic::Rect { .. }
                | MkuiGraphic::Ellipse { .. }
                | MkuiGraphic::Arc { .. }
        ),
        "radius" => matches!(graphic, MkuiGraphic::Circle { .. }),
        "start_angle" | "end_angle" => matches!(graphic, MkuiGraphic::Arc { .. }),
        "width" => true,
        _ => false,
    }
}

fn check_placeholders(
    expr: &str,
    required: &[&str],
    allowed: &[&str],
    loc: &str,
    diags: &mut Vec<Diagnostic>,
) {
    if expr.contains(';') {
        diags.push(Diagnostic::error(
            "PROFILE_EXPR_SEMICOLON",
            loc,
            "表达式中禁止包含分号 `;`",
        ));
        return;
    }

    let mut found = Vec::new();
    let bytes = expr.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            let Some(rel_end) = expr[i + 1..].find('}') else {
                diags.push(Diagnostic::error(
                    "PROFILE_EXPR_BRACE",
                    loc,
                    "表达式存在未闭合的 `{`",
                ));
                return;
            };
            let ph = &expr[i + 1..i + 1 + rel_end];
            if !allowed.contains(&ph) {
                diags.push(Diagnostic::error(
                    "PROFILE_EXPR_UNKNOWN_PLACEHOLDER",
                    loc,
                    format!("表达式包含未允许的占位符 `{{{ph}}}`"),
                ));
            }
            found.push(ph.to_string());
            i += rel_end + 2;
        } else if bytes[i] == b'}' {
            diags.push(Diagnostic::error(
                "PROFILE_EXPR_BRACE",
                loc,
                "表达式存在多余的 `}`",
            ));
            return;
        } else {
            i += 1;
        }
    }

    for &req in required {
        if !found.iter().any(|f| f == req) {
            diags.push(Diagnostic::error(
                "PROFILE_EXPR_MISSING_PLACEHOLDER",
                loc,
                format!("表达式缺少必需占位符 `{{{req}}}`"),
            ));
        }
    }
}

// 只接受单条简单声明；复杂 C++ 类型和重载由宿主头文件声明。
fn valid_decl(decl: &str, lang: SymbolLang) -> bool {
    let s = decl.strip_suffix(';').unwrap_or(decl).trim_end();
    let external = s.starts_with("extern ");
    let s = s.strip_prefix("extern ").unwrap_or(s).trim_start();
    let s = if external && lang == SymbolLang::Cpp {
        s.strip_prefix("\"C\" ").unwrap_or(s).trim_start()
    } else {
        s
    };
    if !s
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"_ \t*&:,()".contains(&b))
        || (lang == SymbolLang::C && s.contains([':', '&']))
        || s.split_whitespace()
            .any(|w| matches!(w, "static" | "using" | "namespace" | "typedef"))
    {
        return false;
    }
    let head = match s.split_once('(') {
        Some((head, args)) => {
            let Some(args) = args.strip_suffix(')') else {
                return false;
            };
            if args.contains(['(', ')'])
                || (!args.is_empty() && args.split(',').any(|a| a.trim().is_empty()))
            {
                return false;
            }
            head.trim_end()
        }
        None if external => s,
        None => return false,
    };
    let Some((ty, name)) = head.rsplit_once([' ', '\t', '*', '&']) else {
        return false;
    };
    !ty.trim().is_empty() && !ty.contains([',', ')']) && is_valid_c_ident(name)
}

fn validate_symbol_ref(
    profile: &CodegenProfile,
    sym_ref: &SymbolRef,
    loc: &str,
    slot: Slot,
    required: bool,
    diags: &mut Vec<Diagnostic>,
) {
    let has_sym = sym_ref
        .symbol
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let has_expr = sym_ref
        .expr
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());

    if has_sym && has_expr || sym_ref.call.is_some() && (has_sym || has_expr) {
        diags.push(Diagnostic::error(
            if sym_ref.call.is_some() {
                "PROFILE_INVALID_CALL"
            } else {
                "PROFILE_SYMBOL_CONFLICT"
            },
            loc,
            "symbol、expr 与 call 只能填写一种",
        ));
        return;
    }
    if sym_ref.is_empty() {
        if required {
            diags.push(Diagnostic::error(
                "PROFILE_SYMBOL_REQUIRED",
                loc,
                "此项为必填符号引用，请填写 symbol、expr 或 call",
            ));
        }
        return;
    }
    let host_name = sym_ref
        .call
        .as_ref()
        .map(|c| c.callee.as_str())
        .or(sym_ref.symbol.as_deref())
        .unwrap_or_default()
        .trim();
    if let Some(suffix) = host_name
        .trim_start_matches("::")
        .strip_prefix(&profile.prefix)
        .and_then(|s| s.strip_prefix('_'))
        && is_valid_c_ident(suffix)
        && is_reserved_api_name(suffix)
    {
        diags.push(Diagnostic::error(
            "PROFILE_NAME_CONFLICT",
            loc,
            format!("宿主名称 `{host_name}` 与生成符号冲突"),
        ));
    }
    if let Some(call) = &sym_ref.call {
        if slot == Slot::Bind && !call.args.is_empty() {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                loc,
                "直接绑定仅支持零参读取，多参数调用请使用业务图",
            ));
        }
        validate_call(profile, slot, sym_ref.lang, call, loc, diags);
    }
    if let Some(decl) = sym_ref.decl.as_deref().map(str::trim)
        && !decl.is_empty()
        && !valid_decl(decl, sym_ref.lang)
    {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_CALL",
            format!("{loc}.decl"),
            "仅允许单条 extern 声明或函数原型，复杂声明请使用头文件",
        ));
    }
    if let Some(inc) = sym_ref.include.as_deref() {
        let trimmed = inc.trim();
        if !trimmed.is_empty()
            && !trimmed
                .split('/')
                .all(|s| valid_segment(s) && !matches!(s, "." | ".."))
        {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                format!("{loc}.include"),
                "请填写 #include 内的相对头文件路径",
            ));
        }
        if !trimmed.is_empty() && AMBIGUOUS_INCLUDES.contains(&trimmed) {
            diags.push(Diagnostic::warn(
                "WARN_AMBIGUOUS_INCLUDE",
                loc,
                format!(
                    "头文件名 `{trimmed}` 容易与其他模块重名，建议填写唯一相对路径（如 `seasons/2027/protocol.h`）"
                ),
            ));
        }
    }

    if let Some(sym) = sym_ref
        .symbol
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if sym.contains("using namespace") {
            diags.push(Diagnostic::error(
                "PROFILE_FORBID_USING_NAMESPACE",
                loc,
                "禁止使用 `using namespace`",
            ));
        }
        match sym_ref.lang {
            SymbolLang::C => {
                if sym.contains("::") {
                    diags.push(Diagnostic::error(
                        "PROFILE_C_NAMESPACE",
                        loc,
                        "lang = \"c\" 时不允许出现 C++ 作用域运算符 `::`",
                    ));
                } else if !is_valid_c_ident(sym) {
                    diags.push(Diagnostic::error(
                        "PROFILE_INVALID_SYMBOL",
                        loc,
                        format!("非法 C 标识符: `{sym}`"),
                    ));
                }
            }
            SymbolLang::Cpp => {
                if !is_valid_cpp_qualified(sym) {
                    diags.push(Diagnostic::error(
                        "PROFILE_INVALID_SYMBOL",
                        loc,
                        format!("非法 C++ 限定符名: `{sym}`"),
                    ));
                } else if sym.contains("::") && !sym.starts_with("::") {
                    diags.push(Diagnostic::warn(
                        "WARN_CPP_UNQUALIFIED",
                        loc,
                        format!("C++ 限定名 `{sym}` 建议以全局 `::{sym}` 开头，避免命名空间遮蔽"),
                    ));
                }
            }
        }
    }

    if let Some(expr) = sym_ref
        .expr
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if expr.contains("using namespace") {
            diags.push(Diagnostic::error(
                "PROFILE_FORBID_USING_NAMESPACE",
                loc,
                "表达式禁止包含 `using namespace`",
            ));
        }
        if sym_ref.lang == SymbolLang::C && expr.contains("::") {
            diags.push(Diagnostic::error(
                "PROFILE_C_NAMESPACE",
                loc,
                "lang = \"c\" 时表达式不允许出现 `::`",
            ));
        }
        check_placeholders(expr, slot.frame_args(), slot.frame_args(), loc, diags);
    }
}

/// 先识别版本，再解释字段；新版字段即使不兼容也应报告升级而非语法错误。
pub fn parse_profile_toml(profile_toml: &str) -> Result<CodegenProfile, Diagnostic> {
    let syntax = |e: toml::de::Error| {
        Diagnostic::error(
            "PROFILE_TOML_SYNTAX",
            "codegen/profile.toml",
            format!("TOML 解析失败: {e}"),
        )
    };
    let value: toml::Table = toml::from_str(profile_toml).map_err(syntax)?;
    let schema = match value.get("schema") {
        None => 1,
        Some(toml::Value::Integer(n)) if matches!(*n, 1 | 2) => *n as u32,
        Some(other) => {
            return Err(Diagnostic::error(
                "PROFILE_UNSUPPORTED_SCHEMA",
                "codegen/profile.toml:schema",
                format!("不支持配置版本 {other}，当前仅支持 1 与 2"),
            ));
        }
    };
    let mut profile: CodegenProfile = toml::Value::Table(value).try_into().map_err(syntax)?;
    profile.schema = schema;
    match profile.preset.as_deref() {
        Some("uicrm-legacy") => {
            return Err(Diagnostic::error(
                "PROFILE_RECONFIGURE_REQUIRED",
                "codegen/profile.toml:preset",
                "旧站专用配置已停止支持，请重新配置接入方式",
            ));
        }
        Some("uicrm-new") => profile.preset = None,
        _ => {}
    }
    if profile.libraries.len() > 1 {
        let mut seen = HashSet::new();
        profile.libraries.retain(|lib| seen.insert(lib.clone()));
    }
    Ok(profile)
}

/// 打开、校验与生成的共同入口。仅 v1 的位置端口需要借助源码签名恢复。
pub fn prepare_profile(
    profile_toml: &str,
    doc: &MkuiDocument,
    code_files: &BTreeMap<String, String>,
) -> Result<CodegenProfile, Diagnostic> {
    let mut profile = parse_profile_toml(profile_toml)?;
    super::migrate::prepare_flows(&mut profile, doc, code_files)?;
    Ok(profile)
}

/// 使用与预览一致的图编译、路径与名称冲突检查，不写盘。
pub fn validate_profile_toml_and_code(
    profile_toml: &str,
    doc: &MkuiDocument,
    code_files: &BTreeMap<String, String>,
) -> Vec<Diagnostic> {
    let bundle = CodegenBundle {
        profile_toml: profile_toml.into(),
        code_files: code_files.clone(),
        lib_overrides: BTreeMap::new(),
    };
    match crate::generate::render_project(doc, &bundle, &Default::default()) {
        Ok(project) => project.diagnostics,
        Err(e) => vec![Diagnostic::error(
            "PREVIEW_ERROR",
            "codegen/profile.toml",
            e.to_string(),
        )],
    }
}

/// 校验完整 `CodegenProfile` 与设计文档之间的兼容性与陷阱
pub fn validate_profile(profile: &CodegenProfile, doc: &MkuiDocument) -> Vec<Diagnostic> {
    let mut diags = Vec::new();

    if !matches!(profile.schema, 1 | 2) {
        diags.push(Diagnostic::error(
            "PROFILE_UNSUPPORTED_SCHEMA",
            "codegen/profile.toml:schema",
            format!(
                "不支持配置版本 schema = {}，当前仅支持 1 与 2",
                profile.schema
            ),
        ));
    }

    if !is_valid_prefix(&profile.prefix) {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_PREFIX",
            "codegen/profile.toml:prefix",
            format!(
                "前缀 `{}` 非法：须匹配 ^[a-z][a-z0-9_]{{0,23}}$，且不得以 ui_ 开头或为保留词",
                profile.prefix
            ),
        ));
    }

    // 画面筛选检查
    if !profile.frames.is_empty() {
        let valid_ids: HashSet<&str> = doc.frames.iter().map(|f| f.id.as_str()).collect();
        let valid_names: HashSet<&str> = doc.frames.iter().map(|f| f.name.as_str()).collect();
        for f in &profile.frames {
            if !valid_ids.contains(f.as_str()) && !valid_names.contains(f.as_str()) {
                diags.push(Diagnostic::error(
                    "PROFILE_UNKNOWN_FRAME",
                    "codegen/profile.toml:frames",
                    format!("配置引用的画面 `{f}` 在当前设计中不存在"),
                ));
            }
        }
    }

    if profile.runtime.min_interval_ms < 34 {
        diags.push(Diagnostic::warn(
            "WARN_RATE_LIMIT",
            "codegen/profile.toml:runtime.min_interval_ms",
            format!(
                "最小发包间隔 {} ms 高于裁判系统 30 Hz 安全推荐上限（建议 >= 34 ms）",
                profile.runtime.min_interval_ms
            ),
        ));
    }

    // 非 ASCII 文本提示
    if profile.text_encoding == super::ProfileTextEncoding::Utf8 {
        for frame in &doc.frames {
            for g in &frame.graphics {
                if let MkuiGraphic::Text {
                    id,
                    text,
                    display_name,
                    ..
                } = g
                    && !text.is_ascii()
                {
                    let mut d = Diagnostic::warn(
                        "WARN_UTF8_NON_ASCII",
                        format!("frame[{}]/graphic[{}]", frame.name, g.figure_name()),
                        format!(
                            "文本图元「{display_name}」含非 ASCII 字符，当前以 UTF-8 编码，上车前请核对选手端字符集"
                        ),
                    );
                    d.frame_id = Some(frame.id.clone());
                    d.graphic_id = Some(id.clone());
                    diags.push(d);
                }
            }
        }
    }

    if profile.transport.kind == TransportKind::Frame && profile.transport.max_frame < 120 {
        diags.push(Diagnostic::error(
            "PROFILE_MAX_FRAME_TOO_SMALL",
            "codegen/profile.toml:transport.max_frame",
            "frame 模式 max_frame 至少需 120 字节以容纳 7 图帧",
        ));
    }

    validate_io(profile, &mut diags);

    // 用户符号目录检查
    let mut seen_sym_ids = HashSet::new();
    for sym in &profile.symbols {
        if !is_valid_c_ident(&sym.id) {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_SYMBOL_ID",
                format!("codegen/profile.toml:symbols[{}]", sym.id),
                format!("符号目录 ID `{}` 须为合法 C 标识符", sym.id),
            ));
        }
        if !seen_sym_ids.insert(sym.id.as_str()) {
            diags.push(Diagnostic::error(
                "PROFILE_NAME_CONFLICT",
                format!("codegen/profile.toml:symbols[{}]", sym.id),
                format!("符号目录 ID `{}` 重复", sym.id),
            ));
        }
        validate_symbol_ref(
            profile,
            &sym.target_ref,
            &format!("codegen/profile.toml:symbols[{}]", sym.id),
            Slot::Business,
            true,
            &mut diags,
        );
    }

    for (idx, b) in profile.bind.iter().enumerate() {
        let loc = format!("codegen/profile.toml:bind[{idx}]");
        validate_target(doc, profile, &b.target, None, &loc, &mut diags);
        validate_symbol_ref(profile, &b.source, &loc, Slot::Bind, true, &mut diags);
    }
    let mut seen_api_names = HashSet::new();
    for (idx, ep) in profile.api.iter().enumerate() {
        let loc = format!("codegen/profile.toml:api[{idx}]");
        if !is_valid_c_ident(&ep.name)
            || is_reserved_api_name(&ep.name)
            || !seen_api_names.insert(&ep.name)
        {
            diags.push(Diagnostic::error(
                "PROFILE_NAME_CONFLICT",
                &loc,
                format!("API 名 `{}` 非法、重复或与生成的公共符号冲突", ep.name),
            ));
        }
        validate_target(
            doc,
            profile,
            &ep.target,
            Some(ep.value_type),
            &loc,
            &mut diags,
        );
    }
    diags
}

fn validate_target(
    doc: &MkuiDocument,
    profile: &CodegenProfile,
    target: &str,
    supplied: Option<super::FlowValueType>,
    loc: &str,
    diags: &mut Vec<Diagnostic>,
) {
    use super::FlowValueType::{Float, Int32};
    let Some((_, graphic, field)) = resolve_graphic_target_in_frames(doc, &profile.frames, target)
    else {
        diags.push(Diagnostic::error(
            "PROFILE_UNKNOWN_TARGET",
            loc,
            format!("目标 `{target}` 不在导出范围内或存在多个匹配图元"),
        ));
        return;
    };
    if !validate_field_for_graphic(graphic, field) {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_TARGET_FIELD",
            loc,
            format!("图元 `{}` 不支持字段 `{field}`", graphic.figure_name()),
        ));
    } else if let Some(actual) = supplied {
        let expected = crate::flow::field_expected_type(field, graphic);
        if actual != expected && (actual, expected) != (Int32, Float) {
            diags.push(Diagnostic::error(
                "FLOW_TYPE_MISMATCH",
                loc,
                format!("目标 `{target}` 需要 {expected:?}，收到 {actual:?}"),
            ));
        }
    }
}

fn validate_io(profile: &CodegenProfile, diags: &mut Vec<Diagnostic>) {
    let t = &profile.transport;
    let r = &profile.runtime;
    let runtime = [
        ("robot_id", &r.robot_id),
        ("online", &r.online),
        ("now_ms", &r.now_ms),
        ("port_ready", &r.port_ready),
        ("lock", &r.lock),
        ("unlock", &r.unlock),
    ];
    let frame = t.kind == TransportKind::Frame;
    let mapping = profile.mode == CodegenMode::Mapping;
    if !mapping && !profile.libraries.is_empty() {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_LIBRARY",
            "codegen/profile.toml:libraries",
            "仅映射已有库模式可声明要链接的目标",
        ));
    } else if let Err(d) = validate_libraries(&profile.libraries) {
        diags.push(d);
    }
    if frame && matches!(&t.seq, ModeOrRef::Mode(m) if m == "own") {
        diags.push(Diagnostic::warn(
            "WARN_SHARED_UART_SEQ",
            "codegen/profile.toml:transport.seq",
            "整帧模式使用独立序号，请确保同一串口只有一个发送所有者",
        ));
    }
    if !mapping && (!profile.bind.is_empty() || !profile.symbols.is_empty())
        || mapping && !profile.api.is_empty()
    {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_CALL",
            "codegen/profile.toml:mode",
            "公开 API 使用 api，映射已有库使用 bind 与 symbols，不能混用",
        ));
    }
    for (name, reference, slot, active, error_code) in [
        ("send", &t.send, Slot::Send, !frame, "PROFILE_MISSING_SEND"),
        (
            "write",
            &t.write,
            Slot::Write,
            frame,
            "PROFILE_MISSING_WRITE",
        ),
    ] {
        let loc = format!("codegen/profile.toml:transport.{name}");
        let configured = reference.as_ref().filter(|s| !s.is_empty());
        if active && mapping {
            if let Some(s) = configured {
                validate_symbol_ref(profile, s, &loc, slot, true, diags);
                if s.call.is_some() && t.send_ok.is_some() {
                    diags.push(Diagnostic::error(
                        "PROFILE_INVALID_CALL",
                        &loc,
                        "call 与 send_ok 不能并存",
                    ));
                }
            } else {
                diags.push(Diagnostic::error(
                    error_code,
                    &loc,
                    format!("请配置 transport.{name}"),
                ));
            }
        } else if configured.is_some() {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                loc,
                "当前接入方式不使用此发送配置",
            ));
        }
    }
    if let Some(expr) = &t.send_ok {
        let loc = "codegen/profile.toml:transport.send_ok";
        if !mapping || frame {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                loc,
                "send_ok 仅适用于载荷发送表达式",
            ));
        } else {
            check_placeholders(expr, &["ret"], &["ret", "len"], loc, diags);
        }
    }
    for (name, mode, slot, default) in [
        ("crc8", &t.crc8, Slot::Crc, "builtin"),
        ("crc16", &t.crc16, Slot::Crc, "builtin"),
        ("seq", &t.seq, Slot::Runtime, "own"),
    ] {
        let loc = format!("codegen/profile.toml:transport.{name}");
        match mode {
            ModeOrRef::Mode(m) if m == default => {}
            ModeOrRef::Ref(s) if mapping && frame => {
                validate_symbol_ref(profile, s, &loc, slot, true, diags)
            }
            _ => diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                loc,
                format!("{name} 应为 `{default}`，仅映射已有库的整帧通道可引用外部实现"),
            )),
        }
    }
    if r.lock.as_ref().is_some_and(|s| !s.is_empty())
        != r.unlock.as_ref().is_some_and(|s| !s.is_empty())
    {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_CALL",
            "codegen/profile.toml:runtime.lock",
            "lock / unlock 必须成对配置",
        ));
    }
    for (name, reference) in runtime {
        let loc = format!("codegen/profile.toml:runtime.{name}");
        if let Some(s) = reference.as_ref().filter(|s| !s.is_empty()) {
            if mapping {
                validate_symbol_ref(profile, s, &loc, Slot::Runtime, true, diags);
            } else {
                diags.push(Diagnostic::error(
                    "PROFILE_INVALID_CALL",
                    loc,
                    "公开 API 模式使用回调表而非外部调用",
                ));
            }
        } else if mapping && name == "robot_id" {
            diags.push(Diagnostic::error(
                "PROFILE_MISSING_ROBOT_ID",
                loc,
                "请配置机器人 ID 来源",
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MkuiFrame, MkuiGroup};

    fn empty_doc() -> MkuiDocument {
        MkuiDocument {
            schema_version: 1,
            project_id: "p1".into(),
            name: "test".into(),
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
                graphics: vec![],
            }],
            created_at: "".into(),
            updated_at: "".into(),
        }
    }

    #[test]
    fn api_is_ready_but_mapping_needs_host_bindings() {
        let doc = empty_doc();
        let mut p = CodegenProfile::default();
        assert!(!validate_profile(&p, &doc).iter().any(Diagnostic::is_error));
        p.transport.kind = TransportKind::Frame;
        p.transport.max_frame = 119;
        assert!(
            validate_profile(&p, &doc)
                .iter()
                .any(|d| d.code == "PROFILE_MAX_FRAME_TOO_SMALL")
        );
        let mapping = super::super::get_preset("generic-mapping").unwrap().profile;
        let errors: Vec<_> = validate_profile(&mapping, &doc)
            .into_iter()
            .filter(Diagnostic::is_error)
            .map(|d| d.code)
            .collect();
        assert_eq!(errors, ["PROFILE_MISSING_SEND", "PROFILE_MISSING_ROBOT_ID"]);
    }

    fn mapping() -> CodegenProfile {
        parse_profile_toml(r#"
schema = 2
mode = "mapping"
[transport]
send = { lang = "cpp", include = "vehicle/ui.hpp", call = { callee = "::vehicle::link->Transmit", result = "payload_plus_9", args = [{name="cmd",type="uint16_t",source="cmd_id"},{name="payload",type="const void*",source="data"},{name="length",type="size_t",source="len"}] } }
[runtime]
robot_id = { call = { callee = "host_robot_id", args = [] } }
"#).unwrap()
    }

    #[test]
    fn validates_call_sources_without_reordering_arguments() {
        let doc = empty_doc();
        let mut p = mapping();
        let send = p.transport.send.as_mut().unwrap().call.as_mut().unwrap();
        send.args.swap(0, 2);
        assert!(!validate_profile(&p, &doc).iter().any(Diagnostic::is_error));
        let raw = toml::to_string(&p).unwrap();
        let reopened = prepare_profile(&raw, &doc, &BTreeMap::new()).unwrap();
        assert_eq!(reopened.transport, p.transport);
        let send = p.transport.send.as_mut().unwrap().call.as_mut().unwrap();
        send.args[0].source = Some("cmd_id".into());
        send.args[1].name = "class".into();
        p.runtime.lock = Some(SymbolRef {
            symbol: Some("start".into()),
            ..Default::default()
        });
        let d = validate_profile(&p, &doc);
        assert!(
            d.iter()
                .any(|e| e.code == "PROFILE_INVALID_CALL" && e.location.contains("length"))
        );
        assert!(d.iter().any(|e| e.message.contains("`len`")));
        assert!(
            d.iter()
                .any(|e| e.code == "PROFILE_NAME_CONFLICT" && e.location.contains("class"))
        );
        assert!(
            d.iter()
                .any(|e| e.code == "PROFILE_INVALID_CALL" && e.location.ends_with("runtime.lock"))
        );
    }

    #[test]
    fn rejects_incompatible_contexts_results_and_callees() {
        let doc = empty_doc();
        for (callee, ty, source) in [
            ("::host::id", "int32", "literal:1"),
            ("host_id()", "void*", "null"),
            ("host_id", "uint16_t", "literal:65536"),
            ("host_id", "int32", "context:ctx"),
            ("host_id", "void*", "context:ctx + 1"),
            ("host_id", "void*", "symbol:missing"),
            ("host_id", "uint16_t", "cmd_id"),
            ("host_id", "float", ""),
        ] {
            let mut p = mapping();
            let call = p.runtime.robot_id.as_mut().unwrap().call.as_mut().unwrap();
            call.callee = callee.into();
            call.args.push(super::super::CallArg {
                name: "obj".into(),
                arg_type: ty.into(),
                source: Some(source.into()),
            });
            assert!(
                validate_profile(&p, &doc)
                    .iter()
                    .any(|d| d.code == "PROFILE_INVALID_CALL"),
                "unexpectedly accepted {callee}({ty} = {source})"
            );
        }
        let mut p = mapping();
        p.transport.send_ok = Some("{ret} == {len}".into());
        p.runtime
            .robot_id
            .as_mut()
            .unwrap()
            .call
            .as_mut()
            .unwrap()
            .result = Some("bytes".into());
        let d = validate_profile(&p, &doc);
        assert!(d.iter().any(|e| e.code == "PROFILE_INVALID_CALL" && e.location.ends_with("transport.send")));
        assert!(
            d.iter()
                .any(|e| e.code == "PROFILE_INVALID_CALL"
                    && e.location.ends_with("runtime.robot_id"))
        );
    }

    #[test]
    fn rejects_injected_literals_declarations_and_library_names() {
        use super::super::encode_literal;
        for value in ["1;foo()", "inf", "NaN", "1e100", "0x10"] {
            assert_eq!(encode_literal("float", value, "hud", SymbolLang::C), None);
        }
        assert_eq!(
            encode_literal("text", "a\"\n\\9", "hud", SymbolLang::C).unwrap(),
            "\"a\\\"\\012\\\\9\""
        );
        assert_eq!(
            encode_literal("color", "8", "hud", SymbolLang::Cpp).unwrap(),
            "HUD_COLOR_WHITE"
        );
        assert!(valid_decl("extern unsigned host_id(void);", SymbolLang::C));
        assert!(valid_decl("extern ::board::Link* g_link;", SymbolLang::Cpp));
        for decl in [
            "int x;",
            "extern int x = 0;",
            "int x(); int y();",
            "void f() {}",
            "#include <x>",
        ] {
            assert!(!valid_decl(decl, SymbolLang::C), "accepted {decl}");
        }
        let libs = [
            "Board::Telemetry".into(),
            "host.v2-1+".into(),
            "Board::Telemetry".into(),
        ];
        assert_eq!(
            validate_libraries(&libs).unwrap(),
            ["Board::Telemetry", "host.v2-1+"]
        );
        for bad in ["", "a;other", "::bad", "a::", "a:b", "a/b", "${target}"] {
            assert!(validate_libraries(&[bad.into()]).is_err());
        }
    }

    #[test]
    fn distinguishes_invalid_unsupported_and_unsafe_profiles() {
        let doc = empty_doc();
        for (text, code) in [
            ("schema = [", "PROFILE_TOML_SYNTAX"),
            ("schema = 3\nmode = 'future'", "PROFILE_UNSUPPORTED_SCHEMA"),
            (
                "schema = 1\npreset = 'uicrm-legacy'",
                "PROFILE_RECONFIGURE_REQUIRED",
            ),
            (
                "schema = 1\n[[flows.b.nodes]]\nid='scale'\nkind='scale_offset'",
                "PROFILE_RECONFIGURE_REQUIRED",
            ),
            (
                "schema = 2\n[[flows.b.nodes]]\nid='bad'\nkind='unknown'",
                "PROFILE_RECONFIGURE_REQUIRED",
            ),
            (
                "schema = 2\n[[flows.b.nodes]]\nid='bad'\nkind='const'\nparams=3",
                "PROFILE_RECONFIGURE_REQUIRED",
            ),
        ] {
            assert_eq!(
                prepare_profile(text, &doc, &BTreeMap::new())
                    .unwrap_err()
                    .code,
                code
            );
        }
        let p = prepare_profile(
            "schema=1\npreset='uicrm-new'\nprefix='my_hud'",
            &doc,
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(p.preset.is_none());
        assert_eq!(p.prefix, "my_hud");
    }

    #[test]
    fn migrates_only_unique_v1_code_and_graphic_targets() {
        let mut doc = empty_doc();
        let line = MkuiGraphic::Line {
            id: "graphic-id".into(),
            figure_name: "bar".into(),
            display_name: "电量".into(),
            var_key: Some("battery.bar".into()),
            group_id: "g1".into(),
            layer: 0,
            color: 1,
            line_width: 1,
            dynamic: true,
            visible: true,
            locked: false,
            start_x: 0,
            start_y: 1,
            end_x: 100,
            end_y: 1,
        };
        doc.frames[0].graphics.push(line.clone());
        let raw = r#"schema=1
[flows.battery]
nodes=[
  {id="api",kind="api_entry",params={name="update",args=[{name="raw",type="float"},{name="gain",type="float"}]}},
  {id="fn",kind="code_fn",ref="scale"},
  {id="sink",kind="graphic_sink",ref="battery.bar.percent"}
]
edges=[{from="api.arg1",to="fn.p1"},{from="api.out",to="fn.p0"},{from="fn.out",to="sink.in"}]
"#;
        let source = "float scale(float v, float k) { return v * k; }";
        let mut files = BTreeMap::from([("logic/power.c".into(), source.into())]);
        let p = prepare_profile(raw, &doc, &files).unwrap();
        let g = &p.flows["battery"];
        assert_eq!(g.nodes[1].params["file"], "logic/power.c");
        assert_eq!(g.nodes[2].params["frameId"], "f1");
        assert_eq!(g.nodes[2].params["graphicId"], "graphic-id");
        assert_eq!(g.nodes[2].params["field"], "percent");
        assert_eq!((&*g.edges[0].from, &*g.edges[0].to), ("api.gain", "fn.k"));
        assert_eq!((&*g.edges[1].from, &*g.edges[1].to), ("api.raw", "fn.v"));
        doc.frames[0].graphics.push(line);
        let d = prepare_profile(raw, &doc, &files).unwrap_err();
        assert_eq!(d.node_id.as_deref(), Some("sink"));
        files.insert("other.c".into(), source.into());
        let d = prepare_profile(raw, &doc, &files).unwrap_err();
        assert_eq!(d.node_id.as_deref(), Some("fn"));
        let v2 = prepare_profile(&raw.replace("schema=1", "schema=2"), &doc, &files).unwrap();
        assert_eq!(v2.flows["battery"].edges[0].to, "fn.p1");
        assert_eq!(v2.flows["battery"].nodes[1].params, serde_json::json!({}));
    }

    #[test]
    fn splits_v1_entries_with_shared_dependencies_but_rejects_cross_entry_inputs() {
        let raw = r#"schema=1
[flows.updates]
nodes=[
 {id="a",kind="api_entry",params={name="power",args=[{name="x",type="float"}]}},
 {id="b",kind="api_entry",params={name="heat",args=[{name="y",type="float"}]}},
 {id="c",kind="const",params={type="float",value=1.0}},
 {id="f",kind="code_fn",ref="sum"},{id="g",kind="code_fn",ref="sum"}
]
edges=[{from="a.out",to="f.p0"},{from="b.out",to="g.p0"},{from="c.out",to="f.p1"},{from="c.out",to="g.p1"}]
"#;
        let files = BTreeMap::from([(
            "lib.c".into(),
            "float sum(float v, float k) { return v+k; }".into(),
        )]);
        let doc = empty_doc();
        let p = prepare_profile(raw, &doc, &files).unwrap();
        assert_eq!(
            p.flows["updates_a"]
                .nodes
                .iter()
                .map(|n| n.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "c", "f"]
        );
        assert_eq!(p.flows["updates_b"].edges[0].from, "b.y");
        for bad in [
            raw.replace("c.out", "a.out"),
            raw.replace("heat", "power"),
            format!("{raw}\n[flows.updates_b]"),
        ] {
            let d = prepare_profile(&bad, &doc, &files).unwrap_err();
            assert_eq!(d.code, "PROFILE_RECONFIGURE_REQUIRED");
            assert_eq!(d.flow_id.as_deref(), Some("updates"));
        }
    }

    #[test]
    fn rejects_generated_names_without_reserving_host_members() {
        let doc = empty_doc();
        let mut p = mapping();
        p.runtime
            .robot_id
            .as_mut()
            .unwrap()
            .call
            .as_mut()
            .unwrap()
            .callee = "mk_hud_robot_id".into();
        assert!(
            validate_profile(&p, &doc)
                .iter()
                .any(|d| d.code == "PROFILE_NAME_CONFLICT")
        );
        p.runtime
            .robot_id
            .as_mut()
            .unwrap()
            .call
            .as_mut()
            .unwrap()
            .callee = "host.mk_hud_robot_id".into();
        assert!(!validate_profile(&p, &doc).iter().any(Diagnostic::is_error));
    }

    #[test]
    fn rejects_reserved_prefix_and_missing_placeholder() {
        let doc = empty_doc();
        let mut p = super::super::get_preset("generic-mapping").unwrap().profile;
        p.prefix = "ui_test".into();
        p.transport.send = Some(SymbolRef {
            expr: Some("send_packet({cmd_id})".into()),
            ..Default::default()
        });
        let diags = validate_profile(&p, &doc);
        assert!(diags.iter().any(|d| d.code == "PROFILE_INVALID_PREFIX"));
        assert!(
            diags
                .iter()
                .any(|d| d.code == "PROFILE_EXPR_MISSING_PLACEHOLDER")
        );
    }
}
