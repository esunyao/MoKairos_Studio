//! 从手写文件提取可调用的 C 签名；图中只保留函数引用与实参连接。

pub mod parser;

pub use parser::*;

use crate::archive::unpack::validate_archive_entry_name;
use crate::error::Diagnostic;
use std::collections::{BTreeMap, BTreeSet};

/// 归档可保留旧文件名；输出到固件前必须能安全地作为 CMake 清单项和跨平台路径。
pub fn validate_code_paths(files: &BTreeMap<String, String>) -> Vec<Diagnostic> {
    let mut diagnostics = Vec::new();
    let paths: BTreeSet<_> = files.keys().map(|path| path.to_lowercase()).collect();
    let mut seen = BTreeSet::new();
    for path in files.keys() {
        let key = path.to_lowercase();
        let reason = if validate_archive_entry_name(path).is_err()
            || path
                .chars()
                .any(|c| c.is_control() || ";\"<>|?*$#".contains(c))
            || path.split('/').any(|s| s.ends_with([' ', '.']))
        {
            Some("不是安全的相对路径")
        } else if ![".c", ".cpp", ".h", ".hpp"]
            .iter()
            .any(|ext| path.ends_with(ext))
        {
            Some("仅支持 .c、.cpp、.h 或 .hpp")
        } else if key
            .match_indices('/')
            .any(|(i, _)| paths.contains(&key[..i]))
        {
            Some("文件名与目录名冲突")
        } else if paths.len() != files.len() && !seen.insert(key) {
            Some("与另一文件的路径仅大小写不同")
        } else {
            None
        };
        if let Some(reason) = reason {
            let mut d = Diagnostic::error(
                "PROFILE_INVALID_CODE_PATH",
                format!("code/{path}"),
                format!("手写文件 `{path}`：{reason}"),
            );
            d.file = Some(path.clone());
            diagnostics.push(d);
        }
    }
    diagnostics
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsafe_paths_point_to_the_offending_file() {
        let mut files = BTreeMap::from([
            ("logic/power.c".into(), String::new()),
            ("中文说明/电量.h".into(), String::new()),
        ]);
        assert!(validate_code_paths(&files).is_empty());
        for path in [
            "/x.c",
            "../x.c",
            "D:/x.c",
            "b\\f.c",
            "x//a.h",
            "./x.h",
            "a.cmake",
            "a;file.c",
            "x\ny.cpp",
            "logic/POWER.c",
            "Logic/POWER.c/inside.h",
        ] {
            files.insert(path.into(), String::new());
            let issues = validate_code_paths(&files);
            assert!(
                issues
                    .iter()
                    .any(|d| d.code == "PROFILE_INVALID_CODE_PATH" && d.file.is_some()),
                "{path}"
            );
            files.remove(path);
        }
    }
}
