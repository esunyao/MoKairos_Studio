//! v1 位置端口只能在原签名和目标均可确定时迁移。v2 不推测或回填丢失的连线。

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::codefile::{CodeFunctionInfo, parse_c_file};
use crate::error::Diagnostic;
use crate::model::MkuiDocument;

use super::{
    CodegenProfile, FlowGraph, FlowNode, is_reserved_api_name, is_valid_c_ident,
    resolve_graphic_target_in_frames, validate_field_for_graphic,
};

fn blocked(flow: &str, node: Option<&str>, reason: impl Into<String>) -> Diagnostic {
    let mut loc = format!("codegen/profile.toml:flows.{flow}");
    if let Some(id) = node {
        loc.push_str(&format!(".nodes[{id}]"));
    }
    let mut d = Diagnostic::error("PROFILE_RECONFIGURE_REQUIRED", loc, reason);
    d.flow_id = Some(flow.into());
    d.node_id = node.map(str::to_owned);
    d
}

pub(super) fn prepare_flows(
    profile: &mut CodegenProfile,
    doc: &MkuiDocument,
    code_files: &BTreeMap<String, String>,
) -> Result<(), Diagnostic> {
    let mut needs_catalog = false;
    for (id, graph) in &profile.flows {
        for n in &graph.nodes {
            if !n.params.is_object() {
                return Err(blocked(id, Some(&n.id), "节点参数必须是表，无法安全读取"));
            }
            match n.kind.as_str() {
                "code_fn" => needs_catalog = true,
                "api_entry" | "symbol_source" | "external_fn" | "const" | "session_state"
                | "graphic_sink" => {}
                other => {
                    return Err(blocked(
                        id,
                        Some(&n.id),
                        format!("不支持节点 `{other}`，请将计算逻辑移到纯代码后重新配置"),
                    ));
                }
            }
        }
    }
    if profile.schema != 1 || profile.flows.is_empty() {
        return Ok(());
    }
    let mut catalog = BTreeMap::new();
    if needs_catalog {
        for (path, content) in code_files {
            if path.ends_with(".c") {
                catalog.insert(
                    path.as_str(),
                    parse_c_file(path, content, &profile.prefix).functions,
                );
            }
        }
    }
    let mut names: HashSet<String> = profile.api.iter().map(|ep| ep.name.clone()).collect();
    let original = std::mem::take(&mut profile.flows);
    let mut ids: HashSet<String> = original.keys().cloned().collect();
    for (id, mut graph) in original {
        let mut nodes = HashSet::new();
        for node in &mut graph.nodes {
            if node.id.is_empty() || node.id.contains('.') || !nodes.insert(&node.id) {
                return Err(blocked(
                    &id,
                    Some(&node.id),
                    "旧节点 ID 为空、含点号或重复，无法确定连线",
                ));
            }
            let fail = |reason: &str| blocked(&id, Some(&node.id), reason);
            match node.kind.as_str() {
                "api_entry" => {
                    let params = node.params.as_object_mut().unwrap();
                    let name = params.entry("name").or_insert_with(|| id.clone().into());
                    let name = name.as_str().unwrap_or_default();
                    if !is_valid_c_ident(name)
                        || is_reserved_api_name(name)
                        || !names.insert(name.into())
                    {
                        return Err(fail("旧入口名称非法、重复或与生成符号冲突"));
                    }
                    params.entry("group").or_insert_with(|| "custom".into());
                    params
                        .entry("args")
                        .or_insert_with(|| serde_json::json!([]));
                    let args = params["args"]
                        .as_array()
                        .ok_or_else(|| fail("旧入口参数不是数组"))?;
                    let mut seen = HashSet::new();
                    for arg in args {
                        let name = arg["name"].as_str().unwrap_or_default();
                        if !is_valid_c_ident(name) || !seen.insert(name) {
                            return Err(fail("旧入口参数名称缺失、重复或非法"));
                        }
                    }
                    for edge in &mut graph.edges {
                        let Some((from, port)) = edge.from.split_once('.') else {
                            continue;
                        };
                        if from != node.id {
                            continue;
                        }
                        let i = if port == "out" {
                            Some(0)
                        } else {
                            port.strip_prefix("arg")
                                .and_then(|idx| idx.parse::<usize>().ok())
                        };
                        let name = i
                            .and_then(|i| args.get(i))
                            .and_then(|arg| arg["name"].as_str())
                            .ok_or_else(|| fail("旧入口端口与原参数列表不匹配"))?;
                        edge.from = format!("{from}.{name}");
                    }
                }
                "code_fn" => {
                    let name = node.node_ref.as_deref().unwrap_or_default();
                    let file = node.params["file"].as_str().filter(|s| !s.is_empty());
                    let (path, function) =
                        unique_function(&catalog, file, name).ok_or_else(|| {
                            fail("找不到唯一可连线的旧代码函数，请重新选择源码与函数")
                        })?;
                    node.params["file"] = path.into();
                    for edge in &mut graph.edges {
                        let Some((to, port)) = edge.to.split_once('.') else {
                            continue;
                        };
                        if to != node.id {
                            continue;
                        }
                        let named = function.params.iter().find(|p| p.name == port);
                        let positional = port
                            .strip_prefix('p')
                            .and_then(|s| s.parse::<usize>().ok())
                            .and_then(|i| function.params.get(i));
                        if let (Some(a), Some(b)) = (named, positional)
                            && a.name != b.name
                        {
                            return Err(fail("旧端口同时对应不同的参数名和位置，无法安全迁移"));
                        }
                        let param = named
                            .or(positional)
                            .ok_or_else(|| fail("旧代码函数端口与原签名不匹配"))?;
                        if param.name != port {
                            edge.to = format!("{to}.{}", param.name);
                        }
                    }
                }
                "graphic_sink" => {
                    let target = node.node_ref.as_deref().unwrap_or_default();
                    let (frame, g, field) =
                        resolve_graphic_target_in_frames(doc, &profile.frames, target)
                            .filter(|(_, g, field)| validate_field_for_graphic(g, field))
                            .ok_or_else(|| {
                                fail("旧图元目标无效或不唯一，请重新选择画面、图元与字段")
                            })?;
                    node.params["frameId"] = frame.id.as_str().into();
                    node.params["graphicId"] = g.id().into();
                    node.params["field"] = field.into();
                }
                "symbol_source" => {
                    if let Some(name) = &mut node.node_ref
                        && !name.starts_with("symbol:")
                    {
                        name.insert_str(0, "symbol:");
                    }
                }
                _ => {}
            }
        }
        let entries: Vec<_> = graph
            .nodes
            .iter()
            .filter(|n| n.kind == "api_entry")
            .collect();
        if entries.len() < 2 {
            profile.flows.insert(id, graph);
        } else {
            split_entries(&id, &graph, &entries, &mut ids, &mut profile.flows)?;
        }
    }
    Ok(())
}

fn unique_function<'a>(
    catalog: &'a BTreeMap<&'a str, Vec<CodeFunctionInfo>>,
    file: Option<&str>,
    name: &str,
) -> Option<(&'a str, &'a CodeFunctionInfo)> {
    let mut found = None;
    for (&path, functions) in catalog {
        if file.is_some_and(|f| f != path) {
            continue;
        }
        for f in functions.iter().filter(|f| f.name == name) {
            if found.is_some() || !f.wireable {
                return None;
            }
            found = Some((path, f));
        }
    }
    found
}

fn closure<'a>(roots: Vec<&'a str>, links: &HashMap<&str, Vec<&'a str>>) -> HashSet<&'a str> {
    let mut stack = roots;
    let mut result = HashSet::new();
    while let Some(id) = stack.pop() {
        if result.insert(id)
            && let Some(next) = links.get(id)
        {
            stack.extend(next.iter().copied());
        }
    }
    result
}

// 沿用旧执行范围：入口的下游，加上这些节点依赖的所有上游；共享常量可复制，入口不可混用。
fn split_entries(
    id: &str,
    graph: &FlowGraph,
    entries: &[&FlowNode],
    ids: &mut HashSet<String>,
    output: &mut BTreeMap<String, FlowGraph>,
) -> Result<(), Diagnostic> {
    let mut next = HashMap::<_, Vec<_>>::new();
    let mut prev = HashMap::<_, Vec<_>>::new();
    let nodes: HashSet<_> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
    let endpoint = |s: &str| s.split_once('.').and_then(|(id, _)| nodes.get(id).copied());
    for edge in &graph.edges {
        let (Some(a), Some(b)) = (endpoint(&edge.from), endpoint(&edge.to)) else {
            return Err(blocked(id, None, "旧多入口图的连线无法解析"));
        };
        next.entry(a).or_default().push(b);
        prev.entry(b).or_default().push(a);
    }
    let mut assigned = HashSet::new();
    for entry in entries {
        let new_id = format!("{id}_{}", entry.id);
        if !ids.insert(new_id.clone()) {
            return Err(blocked(
                id,
                Some(&entry.id),
                format!("拆分后的图名 `{new_id}` 已存在"),
            ));
        }
        let downstream = closure(vec![entry.id.as_str()], &next);
        let included = closure(downstream.into_iter().collect(), &prev);
        if entries
            .iter()
            .any(|e| e.id != entry.id && included.contains(e.id.as_str()))
        {
            return Err(blocked(
                id,
                Some(&entry.id),
                "旧图混用了不同 API 入口的参数，无法安全拆分",
            ));
        }
        let keep = |id: &str| included.contains(id);
        output.insert(
            new_id,
            FlowGraph {
                nodes: graph
                    .nodes
                    .iter()
                    .filter(|n| keep(&n.id))
                    .cloned()
                    .collect(),
                edges: graph
                    .edges
                    .iter()
                    .filter(|e| endpoint(&e.to).is_some_and(keep))
                    .cloned()
                    .collect(),
                layout: graph
                    .layout
                    .iter()
                    .filter(|(id, _)| keep(id))
                    .map(|(id, p)| (id.clone(), *p))
                    .collect(),
            },
        );
        assigned.extend(included);
    }
    if assigned.len() != nodes.len() {
        return Err(blocked(
            id,
            None,
            "旧多入口图存在无法归属的节点，不能无损拆分",
        ));
    }
    Ok(())
}
