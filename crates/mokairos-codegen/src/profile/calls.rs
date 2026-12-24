//! 结构化调用与生成器共用同一套实参类型和字面量规则。

use std::collections::HashSet;
use std::fmt::Write;

use crate::error::Diagnostic;

use super::{
    CallSpec, CodegenProfile, FlowValueType, SymbolLang, is_valid_c_ident, is_valid_cpp_qualified,
};

const COLORS: [&str; 9] = [
    "TEAM", "YELLOW", "GREEN", "ORANGE", "PURPLE", "PINK", "CYAN", "BLACK", "WHITE",
];

/// 从值生成 C/C++ 表达式，不把输入当成源码；size_t 按目标板的 32 位范围检查。
pub fn encode_literal(ty: &str, value: &str, prefix: &str, lang: SymbolLang) -> Option<String> {
    match ty {
        "int32" => match value.parse::<i32>().ok()? {
            i32::MIN => Some("(-2147483647 - 1)".into()),
            n => Some(n.to_string()),
        },
        "uint16_t" => Some(format!("{}u", value.parse::<u16>().ok()?)),
        "uint32_t" | "size_t" => Some(format!("{}u", value.parse::<u32>().ok()?)),
        "float" => {
            let n = value.parse::<f32>().ok()?;
            n.is_finite().then(|| format!("{n:?}f"))
        }
        "bool" => {
            let v = match value {
                "true" | "1" => true,
                "false" | "0" => false,
                _ => return None,
            };
            Some(if lang == SymbolLang::Cpp {
                v.to_string()
            } else {
                u8::from(v).to_string()
            })
        }
        "color" => {
            let color = match value.parse::<usize>() {
                Ok(i) => COLORS.get(i)?,
                Err(_) => COLORS
                    .iter()
                    .find(|name| name.eq_ignore_ascii_case(value))?,
            };
            Some(format!("{}_COLOR_{color}", prefix.to_ascii_uppercase()))
        }
        "text" => {
            let mut s = String::with_capacity(value.len() + 2);
            s.push('"');
            for b in value.bytes() {
                match b {
                    0 => return None,
                    b'"' | b'\\' | b'?' => {
                        s.push('\\');
                        s.push(b as char);
                    }
                    b' '..=b'~' => s.push(b as char),
                    // 固定三位八进制转义不吞后面的数位，也不依赖编译器源字符集。
                    _ => write!(s, "\\{b:03o}").unwrap(),
                }
            }
            s.push('"');
            Some(s)
        }
        _ => None,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Slot {
    Business,
    Send,
    Write,
    Crc,
    Runtime,
    Bind,
}

impl Slot {
    pub(super) fn frame_args(self) -> &'static [&'static str] {
        match self {
            Self::Send => &["cmd_id", "data", "len"],
            Self::Write | Self::Crc => &["buf", "len"],
            _ => &[],
        }
    }
}

fn valid_path(path: &str, lang: SymbolLang) -> bool {
    let mut parts = path.split(['.', '-']);
    let root = parts.next().unwrap_or_default();
    let valid_root = match lang {
        SymbolLang::C => is_valid_c_ident(root),
        SymbolLang::Cpp => is_valid_cpp_qualified(root),
    };
    if !valid_root {
        return false;
    }
    let mut rest = &path[root.len()..];
    while !rest.is_empty() {
        let Some(tail) = rest.strip_prefix("->").or_else(|| rest.strip_prefix('.')) else {
            return false;
        };
        let seg = tail.split(['.', '-']).next().unwrap_or_default();
        if !is_valid_c_ident(seg) {
            return false;
        }
        rest = &tail[seg.len()..];
    }
    true
}

fn flow_type(ty: &str) -> Option<FlowValueType> {
    match ty {
        "int32" => Some(FlowValueType::Int32),
        "float" => Some(FlowValueType::Float),
        "bool" => Some(FlowValueType::Bool),
        "color" => Some(FlowValueType::Color),
        "text" => Some(FlowValueType::Text),
        _ => None,
    }
}

fn valid_extra_arg(profile: &CodegenProfile, lang: SymbolLang, ty: &str, source: &str) -> bool {
    if let Some(id) = source.strip_prefix("symbol:") {
        return profile.symbols.iter().any(|sym| {
            sym.id == id
                && sym.target_ref.lang == lang
                && sym.target_ref.call.is_none()
                && !sym.target_ref.is_empty()
                && (flow_type(ty) == Some(sym.value_type)
                    || (ty == "float" && sym.value_type == FlowValueType::Int32))
        });
    }
    if let Some(value) = source.strip_prefix("literal:") {
        return encode_literal(ty, value, &profile.prefix, lang).is_some();
    }
    ty == "void*"
        && (source == "null"
            || source
                .strip_prefix("context:")
                .is_some_and(|path| valid_path(path, lang)))
}

pub(super) fn validate_call(
    profile: &CodegenProfile,
    slot: Slot,
    lang: SymbolLang,
    call: &CallSpec,
    loc: &str,
    diags: &mut Vec<Diagnostic>,
) {
    if !valid_path(&call.callee, lang) {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_CALL",
            loc,
            format!(
                "调用路径 `{}` 无效，请填写不含括号的函数或成员路径",
                call.callee
            ),
        ));
    }
    let result_ok = match (slot, call.result.as_deref()) {
        (Slot::Send | Slot::Write, Some("bytes" | "bool" | "tx"))
        | (Slot::Send, Some("payload_plus_9")) => true,
        (Slot::Send | Slot::Write, _) | (_, Some(_)) => false,
        (_, None) => true,
    };
    if !result_ok {
        diags.push(Diagnostic::error(
            "PROFILE_INVALID_CALL",
            loc,
            "仅发送调用需要 result：bytes、bool、tx 或载荷专用的 payload_plus_9",
        ));
    }
    let mut names = HashSet::new();
    let mut connected = HashSet::new();
    for (i, arg) in call.args.iter().enumerate() {
        let path = format!("{loc}.call.args[{i}]({})", arg.name);
        if !is_valid_c_ident(&arg.name) || !names.insert(&arg.name) {
            diags.push(Diagnostic::error(
                "PROFILE_NAME_CONFLICT",
                &path,
                format!("参数 `{}` 须为不重复且非关键字的 C 标识符", arg.name),
            ));
        }
        let ty = arg.arg_type.as_str();
        if slot == Slot::Business {
            if flow_type(ty).is_none() || arg.source.is_some() {
                diags.push(Diagnostic::error(
                    "PROFILE_INVALID_CALL",
                    path,
                    "业务函数仅声明端口类型，参数来源请在业务图中连接",
                ));
            }
            continue;
        }
        let source = arg.source.as_deref().unwrap_or("");
        let valid = if slot.frame_args().contains(&source) {
            connected.insert(source)
                && match source {
                    "cmd_id" => ty == "uint16_t",
                    "len" => matches!(ty, "size_t" | "uint32_t"),
                    "buf" if slot == Slot::Crc => ty == "uint8_t*",
                    "data" | "buf" => matches!(ty, "const uint8_t*" | "const void*"),
                    _ => false,
                }
        } else {
            valid_extra_arg(profile, lang, ty, source)
        };
        if !valid {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                path,
                format!(
                    "参数 `{}` 的来源 `{source}` 缺失、重复或与 `{ty}` 不相容",
                    arg.name
                ),
            ));
        }
    }
    for &required in slot.frame_args() {
        if !connected.contains(required) {
            diags.push(Diagnostic::error(
                "PROFILE_INVALID_CALL",
                loc,
                format!("调用缺少帧参数 `{required}`"),
            ));
        }
    }
}
