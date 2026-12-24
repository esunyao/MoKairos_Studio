//! 内置接入方式

use serde::{Deserialize, Serialize};

use super::{CodegenMode, CodegenProfile, TransportKind};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodegenPresetInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub mode: CodegenMode,
    pub transport_kind: TransportKind,
    pub profile_toml: String,
    pub profile: CodegenProfile,
}

const GENERIC_C_TOML: &str = include_str!("../../profiles/generic-c.toml");
const GENERIC_MAPPING_TOML: &str = include_str!("../../profiles/generic-mapping.toml");

fn parse_preset(id: &str, name: &str, description: &str, raw: &str) -> CodegenPresetInfo {
    let profile: CodegenProfile =
        toml::from_str(raw).unwrap_or_else(|e| panic!("内置预设 {id} 解析失败: {e}"));
    CodegenPresetInfo {
        id: id.to_string(),
        name: name.to_string(),
        description: description.to_string(),
        mode: profile.mode,
        transport_kind: profile.transport.kind,
        profile_toml: raw.replace("\r\n", "\n"),
        profile,
    }
}

/// 返回全部内置官方预设
pub fn builtin_presets() -> Vec<CodegenPresetInfo> {
    vec![
        parse_preset(
            "generic-c",
            "公开 API",
            "业务把数据传给 UI，使用 port_t 回调表接入已有实例。",
            GENERIC_C_TOML,
        ),
        parse_preset(
            "generic-mapping",
            "映射已有库",
            "UI 按节拍读取已有对象，请指定发送方式与机器人 ID 来源。",
            GENERIC_MAPPING_TOML,
        ),
    ]
}

pub fn get_preset(id: &str) -> Option<CodegenPresetInfo> {
    builtin_presets().into_iter().find(|p| p.id == id)
}

pub fn default_profile_toml() -> String {
    GENERIC_C_TOML.replace("\r\n", "\n")
}
