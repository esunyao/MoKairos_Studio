//! 业务图只连接参数。先解析每个节点的实际签名并检查整张图，再按拓扑序生成 C11。

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write;

use crate::codefile::CodeFunctionInfo;
use crate::error::Diagnostic;
use crate::model::{MkuiDocument, MkuiGraphic};
use crate::profile::{
    CodegenMode, CodegenProfile, FlowGraph, FlowNode, FlowValueType, SymbolDecl, SymbolLang,
    encode_literal, is_reserved_api_name, is_valid_c_ident, validate_field_for_graphic,
};

#[derive(Debug, Clone)]
pub struct CompiledApiFlowFn {
    pub name: String,
    pub group: String,
    pub public: bool,
    pub params: Vec<(String, FlowValueType)>,
    pub body_lines: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct CompiledFlows {
    pub mapping_sync_lines: Vec<String>,
    pub api_functions: Vec<CompiledApiFlowFn>,
    pub diagnostics: Vec<Diagnostic>,
}

pub fn field_expected_type(field: &str, graphic: &MkuiGraphic) -> FlowValueType {
    match field {
        "color" => FlowValueType::Color,
        "visible" => FlowValueType::Bool,
        "percent" => FlowValueType::Float,
        "text" => FlowValueType::Text,
        "value" if matches!(graphic, MkuiGraphic::Float { .. }) => FlowValueType::Float,
        _ => FlowValueType::Int32,
    }
}

fn parse_value_type_str(s: &str) -> Option<FlowValueType> {
    match s {
        "int32" => Some(FlowValueType::Int32),
        "float" => Some(FlowValueType::Float),
        "bool" => Some(FlowValueType::Bool),
        "color" => Some(FlowValueType::Color),
        "text" => Some(FlowValueType::Text),
        _ => None,
    }
}

fn make_flow_diag(
    flow_id: &str,
    node_id: Option<&str>,
    code: &str,
    msg: impl Into<String>,
) -> Diagnostic {
    let loc = match node_id {
        Some(nid) => format!("flow[{flow_id}]/node[{nid}]"),
        None => format!("flow[{flow_id}]"),
    };
    let mut d = Diagnostic::error(code, loc, msg);
    d.flow_id = Some(flow_id.to_string());
    d.node_id = node_id.map(str::to_string);
    d
}

type Port<'a> = (&'a str, FlowValueType);
type NodeError = (&'static str, String);

enum Operation<'a> {
    Entry {
        name: &'a str,
        group: &'a str,
        args: Vec<Port<'a>>,
    },
    Value {
        ty: FlowValueType,
        expr: Cow<'a, str>,
    },
    Call {
        callee: &'a str,
        args: Vec<Port<'a>>,
        result: FlowValueType,
    },
    Sink {
        graphic: &'a MkuiGraphic,
        field: &'a str,
        id: &'a str,
        input: Port<'a>,
    },
}

impl<'a> Operation<'a> {
    fn inputs(&self) -> &[Port<'a>] {
        match self {
            Self::Call { args, .. } => args,
            Self::Sink { input, .. } => std::slice::from_ref(input),
            _ => &[],
        }
    }

    fn output(&self, port: &str) -> Option<FlowValueType> {
        match self {
            Self::Entry { args, .. } => args.iter().find(|(n, _)| *n == port).map(|p| p.1),
            Self::Call { result, .. } if port == "out" => Some(*result),
            Self::Value { ty, .. } if port == "out" => Some(*ty),
            _ => None,
        }
    }
}

fn validate_args(args: &[Port<'_>]) -> Result<(), NodeError> {
    let mut names = HashSet::new();
    for &(name, _) in args {
        if !is_valid_c_ident(name) || !names.insert(name) {
            return Err((
                "PROFILE_NAME_CONFLICT",
                format!("参数名 `{name}` 非法或重复"),
            ));
        }
    }
    Ok(())
}

fn arg_type(name: &str, ty: &str) -> Result<FlowValueType, NodeError> {
    parse_value_type_str(ty).ok_or_else(|| {
        (
            "FLOW_TYPE_MISMATCH",
            format!("参数 `{name}` 的端口类型 `{ty}` 不受支持"),
        )
    })
}

fn generated_suffix<'a>(name: &'a str, prefix: &str) -> Option<&'a str> {
    name.strip_prefix(prefix)?.strip_prefix('_')
}

struct Catalog<'a> {
    profile: &'a CodegenProfile,
    functions: HashMap<(&'a str, &'a str), &'a CodeFunctionInfo>,
    symbols: HashMap<&'a str, &'a SymbolDecl>,
    getters: &'a HashMap<String, (FlowValueType, String)>,
    graphics: HashMap<(&'a str, &'a str), Option<&'a MkuiGraphic>>,
    enums: &'a HashMap<String, String>,
}

impl<'a> Catalog<'a> {
    fn resolve(&self, node: &'a FlowNode) -> Result<Operation<'a>, NodeError> {
        let prefix = &self.profile.prefix;
        let reference = node.node_ref.as_deref().unwrap_or_default();
        let param = |key: &str| node.params[key].as_str().unwrap_or_default();
        match node.kind.as_str() {
            "api_entry" => {
                if self.profile.mode != CodegenMode::Api {
                    return Err((
                        "FLOW_MAPPING_FORBIDS_API_ENTRY",
                        "映射已有库不能使用公开入口".into(),
                    ));
                }
                let name = param("name");
                let raw_args = node.params["args"].as_array().ok_or_else(|| {
                    (
                        "PROFILE_NAME_CONFLICT",
                        format!("入口 `{name}` 缺少参数列表 args"),
                    )
                })?;
                let mut args = Vec::with_capacity(raw_args.len());
                for (i, arg) in raw_args.iter().enumerate() {
                    let n = arg["name"].as_str().unwrap_or_default();
                    if !is_valid_c_ident(n)
                        || generated_suffix(n, prefix).is_some_and(is_reserved_api_name)
                        || n == "int32_t"
                    {
                        return Err((
                            "PROFILE_NAME_CONFLICT",
                            format!(
                                "入口 `{name}` 第 {} 个参数名 `{n}` 非法或与生成名称冲突",
                                i + 1
                            ),
                        ));
                    }
                    args.push((n, arg_type(n, arg["type"].as_str().unwrap_or_default())?));
                }
                validate_args(&args)?;
                Ok(Operation::Entry {
                    name,
                    group: param("group"),
                    args,
                })
            }
            "symbol_source" | "external_fn" => {
                if self.profile.mode != CodegenMode::Mapping {
                    return Err((
                        "FLOW_API_FORBIDS_SYMBOL_SOURCE",
                        "公开 API 不能读取宿主符号或调用已有库".into(),
                    ));
                }
                let unknown = || {
                    (
                        "FLOW_UNKNOWN_SYMBOL",
                        format!("符号 `{reference}` 不存在或与节点的值/函数种类不符"),
                    )
                };
                let id = reference.strip_prefix("symbol:").ok_or_else(unknown)?;
                let symbol = self.symbols.get(id).ok_or_else(unknown)?;
                let (ty, expr) = self.getters.get(id).ok_or_else(unknown)?;
                if *ty != symbol.value_type || expr.trim().is_empty() {
                    return Err(unknown());
                }
                match (&symbol.target_ref.call, node.kind.as_str()) {
                    (None, "symbol_source") => Ok(Operation::Value {
                        ty: *ty,
                        expr: Cow::Borrowed(expr),
                    }),
                    (Some(call), "external_fn") => {
                        let mut args = Vec::with_capacity(call.args.len());
                        for arg in &call.args {
                            args.push((arg.name.as_str(), arg_type(&arg.name, &arg.arg_type)?));
                        }
                        validate_args(&args)?;
                        Ok(Operation::Call {
                            callee: expr,
                            args,
                            result: *ty,
                        })
                    }
                    _ => Err(unknown()),
                }
            }
            "code_fn" => {
                let path = param("file");
                let info = self.functions.get(&(path, reference)).ok_or_else(|| {
                    (
                        "FLOW_UNKNOWN_CODE_FN",
                        format!("找不到 `{path}` 中的函数 `{reference}`，请重新选择"),
                    )
                })?;
                let unsupported = || {
                    (
                        "FLOW_UNWIREABLE_CODE_FN",
                        format!(
                            "`{path}` 中的 `{reference}` 不可连线：{}",
                            info.unsupported_reason.as_deref().unwrap_or("签名不兼容")
                        ),
                    )
                };
                if !info.wireable {
                    return Err(unsupported());
                }
                let result = info.port_return.ok_or_else(unsupported)?;
                let mut args = Vec::with_capacity(info.params.len());
                for p in &info.params {
                    args.push((p.name.as_str(), p.port_type.ok_or_else(unsupported)?));
                }
                validate_args(&args)?;
                Ok(Operation::Call {
                    callee: reference,
                    args,
                    result,
                })
            }
            "const" => {
                let typ = param("type");
                let ty = arg_type("value", typ)?;
                let value = &node.params["value"];
                let invalid = || {
                    (
                        "FLOW_INVALID_CONST",
                        format!("常量 value 不是有效的 `{typ}` 值"),
                    )
                };
                let raw = match value {
                    serde_json::Value::String(s) => Cow::Borrowed(s.as_str()),
                    serde_json::Value::Bool(_) | serde_json::Value::Number(_)
                        if ty != FlowValueType::Text =>
                    {
                        Cow::Owned(value.to_string())
                    }
                    _ => return Err(invalid()),
                };
                let expr = encode_literal(typ, &raw, prefix, SymbolLang::C).ok_or_else(invalid)?;
                Ok(Operation::Value {
                    ty,
                    expr: Cow::Owned(expr),
                })
            }
            "session_state" => {
                let (ty, expr) = match reference {
                    "robot_id" => (
                        FlowValueType::Int32,
                        format!("(int32_t){prefix}_robot_id()"),
                    ),
                    "is_ready" => (FlowValueType::Bool, format!("{prefix}_is_ready()")),
                    _ => {
                        return Err(("FLOW_UNKNOWN_SYMBOL", format!("未知会话状态 `{reference}`")));
                    }
                };
                Ok(Operation::Value {
                    ty,
                    expr: Cow::Owned(expr),
                })
            }
            "graphic_sink" => {
                let (frame, graphic_id, field) =
                    (param("frameId"), param("graphicId"), param("field"));
                let missing = || {
                    (
                        "FLOW_UNKNOWN_SINK_TARGET",
                        format!(
                            "目标 `{frame}/{graphic_id}.{field}` 不存在、不唯一或未选入导出画面"
                        ),
                    )
                };
                if frame.is_empty() || graphic_id.is_empty() {
                    return Err(missing());
                }
                let graphic = self
                    .graphics
                    .get(&(frame, graphic_id))
                    .copied()
                    .flatten()
                    .ok_or_else(missing)?;
                let id = self
                    .enums
                    .get(&format!("{frame}:{graphic_id}"))
                    .ok_or_else(missing)?;
                if !validate_field_for_graphic(graphic, field) {
                    return Err((
                        "FLOW_INVALID_SINK_FIELD",
                        format!("图元 `{graphic_id}` 不支持字段 `{field}`"),
                    ));
                }
                let input = ("in", field_expected_type(field, graphic));
                Ok(Operation::Sink {
                    graphic,
                    field,
                    id,
                    input,
                })
            }
            kind => Err(("FLOW_UNKNOWN_NODE_KIND", format!("未知节点类型 `{kind}`"))),
        }
    }
}

/// 文件名和函数名共同确定代码节点。即使从未接线，所有外链定义也会一起参与链接。
pub fn compile_flows(
    profile: &CodegenProfile,
    doc: &MkuiDocument,
    code_functions: &BTreeMap<String, Vec<CodeFunctionInfo>>,
    graphic_enum_map: &HashMap<String, String>,
    symbol_getter_map: &HashMap<String, (FlowValueType, String)>,
) -> CompiledFlows {
    let mut out = CompiledFlows::default();
    let mut api_names: HashSet<_> = profile.api.iter().map(|a| a.name.as_str()).collect();
    for (flow, graph) in &profile.flows {
        for node in graph.nodes.iter().filter(|n| n.kind == "api_entry") {
            let name = node.params["name"].as_str().unwrap_or_default();
            if !is_valid_c_ident(name) || is_reserved_api_name(name) || !api_names.insert(name) {
                out.diagnostics.push(make_flow_diag(
                    flow,
                    Some(&node.id),
                    "PROFILE_NAME_CONFLICT",
                    format!("公开入口 `{name}` 名称非法、重复或与生成名称冲突"),
                ));
            }
        }
    }
    let mut functions = HashMap::new();
    let mut definitions = HashMap::new();
    for (path, file) in code_functions {
        for info in file {
            let name = info.name.as_str();
            let conflict = if let Some(other) = definitions.insert(name, path) {
                Some(format!("外链函数 `{name}` 重复定义，另一处在 `{other}`"))
            } else if !is_valid_c_ident(name)
                || generated_suffix(name, &profile.prefix)
                    .is_some_and(|n| is_reserved_api_name(n) || api_names.contains(n))
            {
                Some(format!("外链函数 `{name}` 名称非法或与生成名称冲突"))
            } else {
                None
            };
            if let Some(message) = conflict {
                let mut d = Diagnostic::error(
                    "PROFILE_NAME_CONFLICT",
                    format!("code/{path}:{}", info.start_line),
                    message,
                );
                d.file = Some(path.clone());
                d.line = Some(info.start_line);
                out.diagnostics.push(d);
            }
            functions.insert((path.as_str(), name), info);
        }
    }
    if profile.flows.is_empty() {
        return out;
    }
    let mut graphics = HashMap::new();
    for frame in &doc.frames {
        if !profile.frames.is_empty()
            && !profile.frames.contains(&frame.id)
            && !profile.frames.contains(&frame.name)
        {
            continue;
        }
        for graphic in &frame.graphics {
            graphics
                .entry((frame.id.as_str(), graphic.id()))
                .and_modify(|g| *g = None)
                .or_insert(Some(graphic));
        }
    }
    let catalog = Catalog {
        profile,
        functions,
        symbols: profile.symbols.iter().map(|s| (s.id.as_str(), s)).collect(),
        getters: symbol_getter_map,
        graphics,
        enums: graphic_enum_map,
    };
    for (flow_id, graph) in &profile.flows {
        compile_single_flow(flow_id, graph, &catalog, &mut out);
    }
    if !out.diagnostics.is_empty() {
        out.api_functions.clear();
        out.mapping_sync_lines.clear();
    }
    out
}

fn endpoint<'a>(
    value: &'a str,
    ids: &HashMap<&str, usize>,
    flow: &str,
    diagnostics: &mut Vec<Diagnostic>,
) -> Option<(usize, &'a str)> {
    let (id, port) = value.split_once('.').unwrap_or((value, ""));
    let Some(&index) = ids.get(id) else {
        diagnostics.push(make_flow_diag(
            flow,
            Some(id),
            "FLOW_MISSING_NODE",
            format!("端点 `{value}` 的节点不存在"),
        ));
        return None;
    };
    if port.is_empty() || port.contains('.') {
        diagnostics.push(make_flow_diag(
            flow,
            Some(id),
            "FLOW_UNKNOWN_PORT",
            format!("端点 `{value}` 应为 节点ID.参数名"),
        ));
        return None;
    }
    Some((index, port))
}

type Incoming<'a> = HashMap<(usize, &'a str), (usize, &'a str)>;

fn compile_single_flow<'a>(
    flow: &str,
    graph: &'a FlowGraph,
    catalog: &Catalog<'a>,
    out: &mut CompiledFlows,
) {
    let diagnostics = &mut out.diagnostics;
    let api = catalog.profile.mode == CodegenMode::Api;
    if flow.trim().is_empty() || flow.contains('.') {
        diagnostics.push(make_flow_diag(
            flow,
            None,
            "PROFILE_NAME_CONFLICT",
            "图 ID 不能为空或包含点号",
        ));
    }
    let count = graph.nodes.len();
    if count == 0 && graph.edges.is_empty() {
        return;
    }
    let mut ids = HashMap::with_capacity(count);
    let mut ops = Vec::with_capacity(count);
    let mut entry = None;
    for (i, node) in graph.nodes.iter().enumerate() {
        let id = node.id.as_str();
        if ids.insert(id, i).is_some() || id.trim().is_empty() || id.contains('.') {
            diagnostics.push(make_flow_diag(
                flow,
                Some(id),
                "PROFILE_NAME_CONFLICT",
                format!("节点 ID `{id}` 为空、重复或包含点号"),
            ));
        }
        if api && node.kind == "api_entry" && entry.replace(i).is_some() {
            diagnostics.push(make_flow_diag(
                flow,
                Some(id),
                "FLOW_API_MULTI_ENTRY",
                "一张图只能有一个公开入口，不能混用不同入口的参数",
            ));
        }
        ops.push(match catalog.resolve(node) {
            Ok(op) => Some(op),
            Err((code, message)) => {
                diagnostics.push(make_flow_diag(flow, Some(id), code, message));
                None
            }
        });
    }
    if api && entry.is_none() {
        diagnostics.push(make_flow_diag(
            flow,
            None,
            "FLOW_API_NO_ENTRY",
            "非空公开 API 图需要一个公开入口",
        ));
    }
    if let Some(index) = entry {
        let id = &graph.nodes[index].id;
        if !graph.nodes.iter().any(|n| n.kind == "graphic_sink") {
            diagnostics.push(make_flow_diag(
                flow,
                Some(id),
                "FLOW_UNUSED_OUTPUT",
                "公开入口没有图元目标",
            ));
        }
        if let Some(Operation::Entry { args, .. }) = &ops[index] {
            for op in ops.iter().flatten() {
                if let Operation::Call { callee, .. } = op
                    && args.iter().any(|(arg, _)| arg == callee)
                {
                    diagnostics.push(make_flow_diag(
                        flow,
                        Some(id),
                        "PROFILE_NAME_CONFLICT",
                        format!("入口参数 `{callee}` 遮蔽同名函数"),
                    ));
                }
            }
        }
    }

    let mut incoming = Incoming::new();
    let mut adj = vec![Vec::new(); count];
    let mut degrees = vec![0usize; count];
    let mut edge_ids = HashSet::new();
    for edge in &graph.edges {
        if let Some(id) = edge.id.as_deref()
            && (id.trim().is_empty() || !edge_ids.insert(id))
        {
            diagnostics.push(make_flow_diag(
                flow,
                None,
                "PROFILE_NAME_CONFLICT",
                format!("连线 ID `{id}` 为空或重复"),
            ));
        }
        let source = endpoint(&edge.from, &ids, flow, diagnostics);
        let target = endpoint(&edge.to, &ids, flow, diagnostics);
        let (Some((from, output)), Some((to, input))) = (source, target) else {
            continue;
        };
        let id = graph.nodes[to].id.as_str();
        if incoming.insert((to, input), (from, output)).is_some() {
            diagnostics.push(make_flow_diag(
                flow,
                Some(id),
                "FLOW_PORT_MULTI_IN",
                format!("输入参数 `{input}` 只能连接一条边"),
            ));
        }
        adj[from].push(to);
        degrees[to] += 1;
        let actual = ops[from].as_ref().and_then(|op| op.output(output));
        let expected = ops[to]
            .as_ref()
            .and_then(|op| op.inputs().iter().find(|p| p.0 == input).map(|p| p.1));
        if ops[from].is_some() && actual.is_none() {
            diagnostics.push(make_flow_diag(
                flow,
                Some(&graph.nodes[from].id),
                "FLOW_UNKNOWN_PORT",
                format!("`{}` 不是有效的输出端口", edge.from),
            ));
        }
        if ops[to].is_some() && expected.is_none() {
            diagnostics.push(make_flow_diag(
                flow,
                Some(id),
                "FLOW_UNKNOWN_PORT",
                format!("`{}` 不是有效的输入端口", edge.to),
            ));
        }
        if let (Some(src), Some(dst)) = (actual, expected)
            && src != dst
            && !(src == FlowValueType::Int32 && dst == FlowValueType::Float)
        {
            diagnostics.push(make_flow_diag(
                flow,
                Some(id),
                "FLOW_TYPE_MISMATCH",
                format!("参数 `{input}` 需要 {dst:?}，`{}` 提供 {src:?}", edge.from),
            ));
        }
    }
    for (i, op) in ops.iter().enumerate() {
        let Some(op) = op else { continue };
        let id = graph.nodes[i].id.as_str();
        for &(param, _) in op.inputs() {
            if !incoming.contains_key(&(i, param)) {
                diagnostics.push(make_flow_diag(
                    flow,
                    Some(id),
                    "FLOW_MISSING_INPUT",
                    format!("节点 `{id}` 的参数 `{param}` 尚未连接"),
                ));
            }
        }
        if let Operation::Call { callee, .. } = op {
            if adj[i].is_empty() {
                diagnostics.push(make_flow_diag(
                    flow,
                    Some(id),
                    "FLOW_UNUSED_OUTPUT",
                    format!("函数 `{callee}` 的返回值没有连接目标"),
                ));
            }
            if !api && *callee == "now_ms" {
                diagnostics.push(make_flow_diag(
                    flow,
                    Some(id),
                    "PROFILE_NAME_CONFLICT",
                    "函数 `now_ms` 与同步函数的参数同名",
                ));
            }
        }
    }

    // 同时就绪时按原节点顺序执行，不依赖哈希表或连线的插入次序。
    let mut ready: BTreeSet<_> = (0..count).filter(|&i| degrees[i] == 0).collect();
    let mut topo = Vec::with_capacity(count);
    while let Some(i) = ready.pop_first() {
        topo.push(i);
        for &next in &adj[i] {
            degrees[next] -= 1;
            if degrees[next] == 0 {
                ready.insert(next);
            }
        }
    }
    if let Some(i) = degrees.iter().position(|&n| n > 0) {
        diagnostics.push(make_flow_diag(
            flow,
            Some(&graph.nodes[i].id),
            "FLOW_CYCLE_DETECTED",
            "节点图中存在环路，请断开循环依赖",
        ));
    }
    if !diagnostics.is_empty() {
        return;
    }

    let prefix = &catalog.profile.prefix;
    let mut lines = Vec::new();
    let mut signature = None;
    if let Some(index) = entry {
        let Some(Operation::Entry { name, group, args }) = &ops[index] else {
            unreachable!()
        };
        for &(arg, _) in args {
            if !incoming
                .values()
                .any(|&(src, port)| src == index && port == arg)
            {
                lines.push(format!("(void){arg};"));
            }
        }
        lines.push(format!("int {prefix}__flow_ok = 1;"));
        signature = Some((*name, *group, args));
    }
    let indent = if api { 4 } else { 8 };
    for i in topo {
        let op = ops[i].as_ref().expect("validated node");
        let input = |port| get_input(prefix, &ops, &incoming, i, port);
        let local = |ty: FlowValueType| match ty {
            FlowValueType::Text => format!("const char* const {prefix}__flow_{i} = "),
            _ => format!("const {} {prefix}__flow_{i} = ", ty.c_type(prefix)),
        };
        match op {
            Operation::Entry { .. } => {}
            Operation::Value { ty, expr } => {
                if !adj[i].is_empty() {
                    lines.push(format!("{}{expr};", local(*ty)));
                }
            }
            Operation::Call {
                callee,
                args,
                result,
            } => {
                let params: Vec<_> = args.iter().copied().map(input).collect();
                lines.push(call_statement(
                    &format!("{}{callee}", local(*result)),
                    &params,
                    indent,
                ));
            }
            Operation::Sink {
                graphic,
                field,
                id,
                input: port,
            } => {
                let value = input(*port);
                let lead = if api {
                    format!("{prefix}__flow_ok &= ")
                } else {
                    String::new()
                };
                lines.push(setter_call(
                    prefix, id, graphic, field, &value, &lead, indent,
                ));
            }
        }
    }
    if let Some((name, group, args)) = signature {
        lines.push(format!("return {prefix}__flow_ok;"));
        out.api_functions.push(CompiledApiFlowFn {
            name: name.to_string(),
            group: group.replace(['\n', '\r'], " ").replace("*/", "* /"),
            public: true,
            params: args
                .iter()
                .map(|&(name, ty)| (name.to_string(), ty))
                .collect(),
            body_lines: lines,
        });
    } else if !lines.is_empty() {
        out.mapping_sync_lines.push("{".into());
        out.mapping_sync_lines
            .extend(lines.into_iter().map(|line| format!("    {line}")));
        out.mapping_sync_lines.push("}".into());
    }
}

/// 输入和类型均已校验；只有 int32 → float 需要显式转换。
fn get_input<'a>(
    prefix: &str,
    ops: &[Option<Operation<'_>>],
    incoming: &Incoming<'a>,
    node: usize,
    (name, expected): Port<'a>,
) -> Cow<'a, str> {
    let &(src, port) = &incoming[&(node, name)];
    let source = ops[src].as_ref().expect("validated source");
    let expr = match source {
        Operation::Entry { .. } => Cow::Borrowed(port),
        _ => Cow::Owned(format!("{prefix}__flow_{src}")),
    };
    if source.output(port) == Some(FlowValueType::Int32) && expected == FlowValueType::Float {
        Cow::Owned(format!("((float)({expr}))"))
    } else {
        expr
    }
}

/// 首行缩进由模板提供；续行按所在函数体的实际缩进排版，绝不拆解用户表达式。
pub(crate) fn call_statement(head: &str, args: &[impl AsRef<str>], indent: usize) -> String {
    let width = head.len()
        + 3
        + args.iter().map(|s| s.as_ref().len()).sum::<usize>()
        + args.len().saturating_sub(1) * 2;
    let wrap = indent + width > 100 && !args.is_empty();
    let mut line = String::with_capacity(width);
    line.push_str(head);
    line.push('(');
    for (i, arg) in args.iter().enumerate() {
        if i != 0 {
            line.push_str(if wrap { "," } else { ", " });
        }
        if wrap {
            write!(line, "\n{:width$}", "", width = indent + 4).unwrap();
        }
        line.push_str(arg.as_ref());
    }
    if wrap {
        write!(line, "\n{:indent$}", "").unwrap();
    }
    line.push_str(");");
    line
}

/// 图和直接绑定共用；调用方先用 validate_field_for_graphic 检查字段。
pub(crate) fn setter_call(
    prefix: &str,
    g_enum: &str,
    graphic: &MkuiGraphic,
    field: &str,
    val_expr: &str,
    lead: &str,
    indent: usize,
) -> String {
    let setter = match field {
        "value" if matches!(graphic, MkuiGraphic::Float { .. }) => "float",
        "value" => "int",
        "percent" => "percent",
        "color" => "color",
        "text" => "text_cstr",
        "visible" => "visible",
        _ => {
            let code = match field {
                "x" => "0",
                "y" => "1",
                "end_x" => "2",
                "end_y" => "3",
                "radius" => "4",
                "start_angle" => "5",
                "end_angle" => "6",
                "width" => "7",
                _ => unreachable!("field checked by validate_field_for_graphic"),
            };
            return call_statement(
                &format!("{lead}{prefix}__set_geom"),
                &[g_enum, code, val_expr],
                indent,
            );
        }
    };
    call_statement(
        &format!("{lead}{prefix}__set_{setter}"),
        &[g_enum, val_expr],
        indent,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codefile::parse_c_file;
    use crate::model::MkuiFrame;
    use crate::profile::{CallArg, CallSpec, FlowEdge, SymbolRef};
    use serde_json::{Value, json};

    const PATH: &str = "logic/power.c";
    const SOURCE: &str = "// 电量换算\nfloat scaled(float raw, float gain, float offset) {\n    return raw * gain + offset;\n}\n";

    fn doc() -> MkuiDocument {
        let frame = MkuiFrame {
            id: "f1".into(),
            name: "Main".into(),
            groups: vec![],
            graphics: vec![MkuiGraphic::Float {
                id: "fg1".into(),
                figure_name: "BAT".into(),
                display_name: "电量".into(),
                var_key: Some("bat.val".into()),
                group_id: "g1".into(),
                layer: 1,
                color: 2,
                line_width: 2,
                dynamic: true,
                visible: true,
                locked: false,
                x: 100,
                y: 200,
                font_size: 20,
                value: 12.0,
            }],
        };
        let second = MkuiFrame {
            id: "f2".into(),
            name: "Other".into(),
            ..frame.clone()
        };
        MkuiDocument {
            schema_version: 1,
            project_id: "p".into(),
            name: "n".into(),
            description: String::new(),
            robot_role: "infantry_3".into(),
            active_frame_id: "f1".into(),
            frames: vec![frame, second],
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn node(id: &str, kind: &str, reference: Option<&str>, params: Value) -> FlowNode {
        FlowNode {
            id: id.into(),
            kind: kind.into(),
            node_ref: reference.map(str::to_owned),
            label: None,
            params,
            position: None,
        }
    }

    fn sink(id: &str, frame: &str) -> FlowNode {
        node(
            id,
            "graphic_sink",
            Some("bat.val.value"),
            json!({
                "frameId": frame, "graphicId": "fg1", "field": "value"
            }),
        )
    }

    fn edge(from: &str, to: &str) -> FlowEdge {
        FlowEdge {
            id: None,
            from: from.into(),
            to: to.into(),
        }
    }

    fn battery() -> FlowGraph {
        FlowGraph {
            nodes: vec![
                node(
                    "api",
                    "api_entry",
                    None,
                    json!({
                        "name": "update_battery", "group": "电量", "args": [
                            {"name":"pct","type":"float"},
                            {"name":"gain","type":"float"},
                            {"name":"offset","type":"float"}
                        ]
                    }),
                ),
                sink("first", "f1"),
                sink("second", "f2"),
                node("calc", "code_fn", Some("scaled"), json!({"file": PATH})),
            ],
            edges: vec![
                edge("api.offset", "calc.offset"),
                edge("calc.out", "second.in"),
                edge("api.pct", "calc.raw"),
                edge("calc.out", "first.in"),
                edge("api.gain", "calc.gain"),
            ],
            ..FlowGraph::default()
        }
    }

    fn enums() -> HashMap<String, String> {
        HashMap::from([
            ("f1:fg1".into(), "HUD_G_FIRST".into()),
            ("f2:fg1".into(), "HUD_G_SECOND".into()),
        ])
    }

    fn run(graph: FlowGraph) -> CompiledFlows {
        let mut profile = CodegenProfile::default();
        profile.flows.insert("battery".into(), graph);
        let code = parse_c_file(PATH, SOURCE, &profile.prefix);
        compile_flows(
            &profile,
            &doc(),
            &BTreeMap::from([(PATH.into(), code.functions)]),
            &enums(),
            &HashMap::new(),
        )
    }

    fn error(graph: FlowGraph, code: &str, node: &str) -> Diagnostic {
        let out = run(graph);
        assert!(out.api_functions.is_empty() && out.mapping_sync_lines.is_empty());
        out.diagnostics
            .iter()
            .find(|d| {
                d.code == code
                    && d.flow_id.as_deref() == Some("battery")
                    && d.node_id.as_deref() == Some(node)
            })
            .unwrap_or_else(|| panic!("expected {code} at {node}: {:?}", out.diagnostics))
            .clone()
    }

    #[test]
    fn named_parameters_are_ordered_by_signature_and_fan_out_once() {
        let mut graph = battery();
        let first = run(graph.clone());
        assert!(first.diagnostics.is_empty(), "{:?}", first.diagnostics);
        let function = &first.api_functions[0];
        assert_eq!(function.name, "update_battery");
        let body = function.body_lines.join("\n");
        assert!(body.contains("scaled(pct, gain, offset)"), "{body}");
        assert_eq!(body.matches("scaled(").count(), 1);
        assert_eq!(body.matches("&= mk_hud__set_float(").count(), 2);
        assert!(body.contains("HUD_G_FIRST") && body.contains("HUD_G_SECOND"));
        assert!(!body.contains("return 1;"));
        graph.edges.reverse();
        assert_eq!(run(graph).api_functions[0].body_lines, function.body_lines);
    }

    #[test]
    fn missing_changed_or_duplicate_connections_never_get_positional_defaults() {
        let mut graph = battery();
        graph.edges[0].to = "calc.p2".into();
        assert!(
            error(graph.clone(), "FLOW_MISSING_INPUT", "calc")
                .message
                .contains("offset")
        );
        error(graph, "FLOW_UNKNOWN_PORT", "calc");
        let mut graph = battery();
        graph.edges[2].from = "api.out".into();
        error(graph, "FLOW_UNKNOWN_PORT", "api");
        let mut graph = battery();
        graph.edges.push(edge("api.gain", "calc.raw"));
        error(graph, "FLOW_PORT_MULTI_IN", "calc");
        let mut graph = battery();
        graph.nodes[0].params["args"][0]["type"] = json!("bool");
        assert!(
            error(graph, "FLOW_TYPE_MISMATCH", "calc")
                .message
                .contains("raw")
        );
        let mut graph = battery();
        graph.edges[0] = edge("first.in", "api.offset");
        error(graph, "FLOW_UNKNOWN_PORT", "first");
    }

    #[test]
    fn path_identity_and_filtered_or_ambiguous_graphics_are_enforced() {
        let mut graph = battery();
        graph.nodes[3].params["file"] = json!("different/power.c");
        error(graph, "FLOW_UNKNOWN_CODE_FN", "calc");
        let mut graph = battery();
        graph.nodes[2].params["graphicId"] = json!("deleted");
        error(graph, "FLOW_UNKNOWN_SINK_TARGET", "second");
        let mut profile = CodegenProfile::default();
        profile.flows.insert("battery".into(), battery());
        profile.frames.push("f1".into());
        let code = parse_c_file(PATH, SOURCE, &profile.prefix);
        let files = BTreeMap::from([(PATH.into(), code.functions)]);
        let check =
            |profile: &CodegenProfile, doc: &MkuiDocument, ids: &HashMap<String, String>| {
                let out = compile_flows(profile, doc, &files, ids, &HashMap::new());
                assert!(
                    out.diagnostics
                        .iter()
                        .any(|d| d.code == "FLOW_UNKNOWN_SINK_TARGET"
                            && d.node_id.as_deref() == Some("second"))
                );
                assert!(out.api_functions.is_empty());
            };
        check(&profile, &doc(), &enums());
        profile.frames.clear();
        let mut ids = enums();
        ids.remove("f2:fg1");
        check(&profile, &doc(), &ids);
        let mut ambiguous = doc();
        let duplicate = ambiguous.frames[1].graphics[0].clone();
        ambiguous.frames[1].graphics.push(duplicate);
        check(&profile, &ambiguous, &enums());
    }

    #[test]
    fn rejects_cycles_mixed_entries_and_unconsumed_calls() {
        let mut graph = battery();
        graph.edges[0].from = "calc.out".into();
        assert!(
            run(graph)
                .diagnostics
                .iter()
                .any(|d| d.code == "FLOW_CYCLE_DETECTED")
        );
        let mut graph = battery();
        let mut second = graph.nodes[0].clone();
        second.id = "other".into();
        second.params["name"] = json!("update_other");
        graph.nodes.push(second);
        graph.edges[0].from = "other.offset".into();
        error(graph, "FLOW_API_MULTI_ENTRY", "other");
        let mut graph = battery();
        graph.edges[1].from = "api.pct".into();
        graph.edges[3].from = "api.offset".into();
        error(graph, "FLOW_UNUSED_OUTPUT", "calc");
    }

    #[test]
    fn duplicate_or_reserved_names_block_linkage_even_in_unused_files() {
        let mut graph = battery();
        graph.nodes[0].params["name"] = json!("poll");
        error(graph, "PROFILE_NAME_CONFLICT", "api");
        let mut graph = battery();
        graph.nodes[0].params["args"][1]["name"] = json!("class");
        error(graph, "PROFILE_NAME_CONFLICT", "api");
        let mut graph = battery();
        graph.nodes[1].id = "second".into();
        error(graph, "PROFILE_NAME_CONFLICT", "second");
        let profile = CodegenProfile::default();
        let mut files = BTreeMap::new();
        for path in ["a.c", "other/a.c"] {
            files.insert(
                path.into(),
                parse_c_file(path, SOURCE, &profile.prefix).functions,
            );
        }
        let out = compile_flows(&profile, &doc(), &files, &enums(), &HashMap::new());
        assert!(
            out.diagnostics
                .iter()
                .any(|d| d.code == "PROFILE_NAME_CONFLICT"
                    && d.file.as_deref() == Some("other/a.c")
                    && d.line.is_some())
        );
    }

    #[test]
    fn zero_arg_entry_can_publish_session_or_typed_constants() {
        let mut graph = FlowGraph {
            nodes: vec![
                node(
                    "api",
                    "api_entry",
                    None,
                    json!({"name":"refresh", "args":[]}),
                ),
                node("session", "session_state", Some("robot_id"), json!({})),
                node(
                    "literal",
                    "const",
                    None,
                    json!({"type":"float", "value":1.25}),
                ),
                sink("first", "f1"),
                sink("second", "f2"),
            ],
            edges: vec![
                edge("session.out", "first.in"),
                edge("literal.out", "second.in"),
            ],
            ..FlowGraph::default()
        };
        let out = run(graph.clone());
        assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
        let body = out.api_functions[0].body_lines.join("\n");
        assert!(body.contains("mk_hud_robot_id()") && body.contains("((float)"));
        graph.nodes[2].params["value"] = json!("3.0f); danger()");
        error(graph, "FLOW_INVALID_CONST", "literal");
        assert!(run(FlowGraph::default()).diagnostics.is_empty());
    }

    #[test]
    fn external_calls_share_one_result_per_graph_and_check_named_ports() {
        let mut profile = CodegenProfile {
            mode: CodegenMode::Mapping,
            ..CodegenProfile::default()
        };
        profile.symbols = vec![
            SymbolDecl {
                id: "reading".into(),
                label: String::new(),
                value_type: FlowValueType::Int32,
                target_ref: SymbolRef {
                    symbol: Some("sensor".into()),
                    ..SymbolRef::default()
                },
            },
            SymbolDecl {
                id: "power".into(),
                label: String::new(),
                value_type: FlowValueType::Float,
                target_ref: SymbolRef {
                    lang: SymbolLang::Cpp,
                    call: Some(CallSpec {
                        callee: "::power.sample".into(),
                        args: ["raw", "gain", "offset"]
                            .into_iter()
                            .map(|name| CallArg {
                                name: name.into(),
                                arg_type: "float".into(),
                                source: None,
                            })
                            .collect(),
                        result: None,
                    }),
                    ..SymbolRef::default()
                },
            },
        ];
        let getters = HashMap::from([
            ("reading".into(), (FlowValueType::Int32, "sensor".into())),
            (
                "power".into(),
                (FlowValueType::Float, "mk_hud__sym_power".into()),
            ),
        ]);
        let graph = FlowGraph {
            nodes: vec![
                node("source", "symbol_source", Some("symbol:reading"), json!({})),
                node("gain", "const", None, json!({"type":"float", "value":8})),
                node("offset", "const", None, json!({"type":"float", "value":20})),
                node("sample", "external_fn", Some("symbol:power"), json!({})),
                sink("first", "f1"),
                sink("second", "f2"),
            ],
            edges: vec![
                edge("offset.out", "sample.offset"),
                edge("source.out", "sample.raw"),
                edge("gain.out", "sample.gain"),
                edge("sample.out", "first.in"),
                edge("sample.out", "second.in"),
            ],
            ..FlowGraph::default()
        };
        profile.flows.insert("left".into(), graph.clone());
        profile.flows.insert("right".into(), graph);
        let compile =
            |p: &CodegenProfile| compile_flows(p, &doc(), &BTreeMap::new(), &enums(), &getters);
        let out = compile(&profile);
        assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
        let body = out.mapping_sync_lines.join("\n");
        assert_eq!(body.matches("mk_hud__sym_power(").count(), 2);
        assert_eq!(body.matches("mk_hud__set_float(").count(), 4);
        assert_eq!(body.matches('{').count(), 2);
        assert!(body.contains("mk_hud__sym_power(\n"), "{body}");
        let left = profile.flows.get_mut("left").unwrap();
        left.edges.push(edge("source.out", "sample.gain"));
        assert!(
            compile(&profile)
                .diagnostics
                .iter()
                .any(|d| d.code == "FLOW_PORT_MULTI_IN")
        );
        profile.symbols.remove(1);
        assert_eq!(
            compile(&profile)
                .diagnostics
                .iter()
                .filter(|d| d.code == "FLOW_UNKNOWN_SYMBOL")
                .count(),
            2
        );
    }
}
