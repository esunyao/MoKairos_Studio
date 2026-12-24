import type { MkuiDocument } from "@/domain/protocol/types";
import {
  getNodePorts,
  indexCodeFunctions,
  isFlowValueType,
  isPortTypeCompatible,
  type NodePortOptions,
  type NodePorts,
} from "./nodeRegistry";
import {
  collectGraphicTargetOptions,
  type CallArg,
  type CodegenDiagnostic,
  type CodegenProfile,
  type FlowGraph,
  type FlowValueType,
  type ParsedCodeFile,
  type SymbolDecl,
  type SymbolLang,
  type SymbolRef,
} from "./types";

/** 浏览器只做预检。规则与 Rust 生成前的检查保持一致，不模拟编译和目标库解析。 */
export function isValidPrefix(prefix: string): boolean {
  return /^[a-z][a-z0-9_]{0,23}$/.test(prefix) && !prefix.startsWith("ui_")
    && !["ui", "crc", "protocol", "frame", "referee"].includes(prefix);
}

const KEYWORDS = (`alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t
  char32_t class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield
  decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if
  inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public
  register reinterpret_cast requires restrict return short signed sizeof static static_assert static_cast struct
  switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void
  volatile wchar_t while xor xor_eq _Alignas _Alignof _Atomic _Bool _Complex _Generic _Imaginary _Noreturn
  _Static_assert _Thread_local`).split(/\s+/);

export function isCIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z_]\w*$/.test(value) && !KEYWORDS.includes(value);
}

const PUBLIC_NAMES = [
  "init", "poll", "poll_auto", "select_frame", "request_redraw", "is_ready", "robot_id", "set_visible",
  "frame_t", "graphic_t", "tx_t", "poll_t", "color_t", "port_t", "custom_on_session_start",
  "custom_on_frame_ready", "custom_on_tick",
];

function generatedName(name: string, prefix: string): boolean {
  const global = name.replace(/^::/, "");
  if (!global.startsWith(`${prefix}_`) || !/^\w+$/.test(global)) return false;
  const suffix = global.slice(prefix.length + 1);
  return suffix.startsWith("_") || PUBLIC_NAMES.includes(suffix);
}

function isPath(path: string, lang: SymbolLang, members: boolean): boolean {
  const segments = members ? path.split(/->|\./) : [path];
  const root = segments[0];
  if (lang === "cpp") {
    if (!root.replace(/^::/, "").split("::").every(isCIdentifier)) return false;
  } else if (!isCIdentifier(root)) return false;
  return segments.slice(1).every(isCIdentifier);
}

function isRelativePath(path: string, segment: RegExp): boolean {
  return path.split("/").every((part) => part !== "." && part !== ".." && segment.test(part));
}

export function validateCodePath(path: string, existing: string[]): string | null {
  if (!isRelativePath(path, /^[A-Za-z0-9_.-]+$/)) {
    return "请输入相对路径，用 / 分隔目录，每段限字母、数字、下划线、点或连字符，不允许 . 与 ..";
  }
  return validateStoredPath(path, existing);
}

/** 旧稿可包含中文或空格；新建限制不能误伤仍能安全导出的合法路径。 */
function validateStoredPath(path: string, existing: string[]): string | null {
  if (!isRelativePath(path, /^[^\\:;"<>|?*$#\u0000-\u001f\u007f-\u009f]+$/) || /[. ](?:\/|$)/.test(path)) {
    return "不是安全的相对路径";
  }
  if (!/\.(?:c|cpp|h|hpp)$/.test(path)) return "扩展名须为 .c、.cpp、.h 或 .hpp";
  const key = path.toLowerCase();
  for (const other of existing) {
    const prev = other.toLowerCase();
    if (key === prev) return `文件 ${other} 已存在（不区分大小写）`;
    if (key.startsWith(`${prev}/`) || prev.startsWith(`${key}/`)) return `文件与目录冲突：${other}`;
  }
  return null;
}

function validLiteral(type: CallArg["type"], value: string): boolean {
  switch (type) {
    case "int32":
      return /^[+-]?\d+$/.test(value) && Number(value) >= -2147483648 && Number(value) <= 2147483647;
    case "uint16_t":
    case "uint32_t":
    case "size_t":
      return /^\+?\d+$/.test(value) && Number(value) <= (type === "uint16_t" ? 65535 : 4294967295);
    case "float":
      return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Math.fround(Number(value)));
    case "bool":
      return /^(?:true|false|0|1)$/.test(value);
    case "color":
      return /^(?:\+?0*[0-8]|team|yellow|green|orange|purple|pink|cyan|black|white)$/i.test(value);
    case "text":
      return !value.includes("\0");
    default:
      return false;
  }
}

function requiredSources(slot: string): string[] {
  switch (slot) {
    case "send": return ["cmd_id", "data", "len"];
    case "write":
    case "crc8":
    case "crc16": return ["buf", "len"];
    default: return [];
  }
}

/** 选项过滤和诊断使用同一来源矩阵。普通业务参数只允许从图中取值。 */
export function isValidCallSource(slot: string, arg: CallArg, lang: SymbolLang, symbols: SymbolDecl[]): boolean {
  const { source, type } = arg;
  if (!source) return false;
  if (source === "null") return type === "void*";
  if (source.startsWith("context:")) return type === "void*" && isPath(source.slice(8), lang, true);
  if (source.startsWith("literal:")) return validLiteral(type, source.slice(8));
  if (source.startsWith("symbol:")) {
    const symbol = symbols.find((s) => s.id === source.slice(7));
    return !!symbol && configured(symbol.ref) && !symbol.ref.call && symbol.ref.lang === lang && isFlowValueType(type)
      && isPortTypeCompatible(symbol.type, type);
  }
  if (!requiredSources(slot).includes(source)) return false;
  if (source === "cmd_id") return type === "uint16_t";
  if (source === "len") return type === "size_t" || type === "uint32_t";
  if (slot === "crc8" || slot === "crc16") return type === "uint8_t*";
  return type === "const uint8_t*" || type === "const void*";
}

type Report = (code: string, location: string, message: string) => void;

function checkExpression(expr: string, required: string[], allowed: string[], path: string, report: Report) {
  if (expr.includes(";")) report("PROFILE_EXPR_SEMICOLON", path, "表达式不能包含分号");
  if (expr.includes("using namespace")) report("PROFILE_FORBID_USING_NAMESPACE", path, "不能引入命名空间");
  const found = new Set<string>();
  const rest = expr.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    if (!allowed.includes(name)) report("PROFILE_EXPR_UNKNOWN_PLACEHOLDER", path, `不支持占位符 {${name}}`);
    found.add(name);
    return "";
  });
  if (/[{}]/.test(rest)) report("PROFILE_EXPR_BRACE", path, "占位符括号不匹配");
  for (const name of required) {
    if (!found.has(name)) report("PROFILE_EXPR_MISSING_PLACEHOLDER", path, `缺少占位符 {${name}}`);
  }
}

function isDeclaration(value: string, lang: SymbolLang): boolean {
  const text = value.trim().replace(/;$/, "").trim();
  const external = text.startsWith("extern ");
  let body = external ? text.slice(7).trimStart() : text;
  if (external && lang === "cpp") body = body.replace(/^"C" /, "").trimStart();
  if (/[^\w \t*&:,()]/.test(body) || (lang === "c" && /[:&]/.test(body))) return false;
  if (/\b(?:static|using|namespace|typedef)\b/.test(body)) return false;
  const parts = /^([\w:*& \t]+?[ \t*&])([A-Za-z_]\w*)\s*(?:\(([^()]*)\))?$/.exec(body);
  if (!parts || !isCIdentifier(parts[2])) return false;
  const args = parts[3];
  return args == null ? external : !args || args.split(",").every((arg) => arg.trim() !== "");
}

function configured(ref?: SymbolRef): boolean {
  return Boolean(ref?.call || ref?.expr?.trim() || ref?.symbol?.trim());
}

function checkRef(
  ref: SymbolRef,
  path: string,
  slot: string,
  profile: CodegenProfile,
  report: Report,
) {
  const { call, lang } = ref;
  const symbol = ref.symbol?.trim();
  const expr = ref.expr?.trim();
  if (!configured(ref)) {
    report("PROFILE_SYMBOL_REQUIRED", path, "请填写符号、表达式或结构化调用");
    return;
  }
  if ((symbol && expr) || (call && (symbol || expr))) {
    report(call ? "PROFILE_INVALID_CALL" : "PROFILE_SYMBOL_CONFLICT", path, "符号、表达式或结构化调用只能填写一种");
    return;
  }
  if (ref.include?.trim() && !isRelativePath(ref.include.trim(), /^[A-Za-z0-9_.+-]+$/)) {
    report("PROFILE_INVALID_CALL", `${path}.include`, "请填写相对头文件路径，不含 #include 或引号");
  }
  if (ref.decl?.trim() && !isDeclaration(ref.decl, lang)) {
    report("PROFILE_INVALID_CALL", `${path}.decl`, "仅支持单条 extern 声明或函数原型");
  }
  if (symbol && !isPath(symbol, lang, false)) report("PROFILE_INVALID_SYMBOL", path, `符号名无效：${symbol}`);
  const external = symbol || call?.callee;
  if (external && generatedName(external, profile.prefix)) {
    report("PROFILE_NAME_CONFLICT", path, `外部名称 ${external} 与生成符号冲突`);
  }
  const required = requiredSources(slot);
  if (expr) {
    if (lang === "c" && expr.includes("::")) report("PROFILE_C_NAMESPACE", path, "C 表达式不能包含 ::");
    checkExpression(expr, required, required, path, report);
  }
  if (!call) return;
  if (slot === "bind" && call.args.length) report("PROFILE_INVALID_CALL", path, "直接绑定只支持零参读取，多参数调用请使用业务图");
  if (!isPath(call.callee, lang, true)) report("PROFILE_INVALID_CALL", `${path}.call.callee`, "函数路径无效，请勿填写括号或实参");
  const names = new Set<string>();
  for (const [index, arg] of call.args.entries()) {
    const location = `${path}.call.args[${index}]`;
    if (!isCIdentifier(arg.name) || names.has(arg.name)) {
      report("PROFILE_NAME_CONFLICT", location, `参数名 ${arg.name} 无效、重复或是关键字`);
    }
    names.add(arg.name);
    if (slot === "symbol") {
      if (!isFlowValueType(arg.type) || arg.source != null) {
        report("PROFILE_INVALID_CALL", location, `业务参数 ${arg.name} 应声明端口类型，在图中选择来源`);
      }
    } else if (!isValidCallSource(slot, arg, lang, profile.symbols)) {
      report("PROFILE_INVALID_CALL", `${location}.source`, `参数 ${arg.name} (${arg.type}) 未连接或来源不匹配`);
    }
  }
  for (const source of required) {
    if (call.args.filter((arg) => arg.source === source).length !== 1) {
      report("PROFILE_INVALID_CALL", `${path}.call.args`, `来源 ${source} 必须且只能连接一次`);
    }
  }
  if (slot === "send" || slot === "write") {
    if (!call.result || (!["bytes", "bool", "tx"].includes(call.result) && !(slot === "send" && call.result === "payload_plus_9"))) {
      report("PROFILE_INVALID_CALL", `${path}.call.result`, "请选择与当前通道匹配的返回语义");
    }
    if (profile.transport.send_ok != null) report("PROFILE_INVALID_CALL", "transport.send_ok", "结构化调用与 send_ok 不能并用");
  } else if (call.result != null) {
    report("PROFILE_INVALID_CALL", `${path}.call.result`, "仅发送调用可指定返回语义");
  }
}

function checkHost(profile: CodegenProfile, report: Report) {
  const { transport, runtime } = profile;
  const frame = transport.kind === "frame";
  const size = transport.max_frame ?? 128;
  if (frame && (!Number.isInteger(size) || size < 120)) {
    report("PROFILE_MAX_FRAME_TOO_SMALL", "transport.max_frame", "整帧容量至少为 120 字节");
  }
  const mapping = profile.mode === "mapping";
  if (!mapping && profile.libraries.length) report("PROFILE_INVALID_LIBRARY", "libraries", "公开 API 不需要映射库");
  if (mapping ? profile.api.length : profile.bind.length || profile.symbols.length) {
    report("PROFILE_INVALID_CALL", "mode", "公开 API 使用 api，映射已有库使用 bind 与 symbols，不能混用");
  }
  profile.libraries.forEach((lib, i) => {
    if (!/^[A-Za-z0-9_.+-]+(?:::[A-Za-z0-9_.+-]+)*$/.test(lib)) {
      report("PROFILE_INVALID_LIBRARY", `libraries[${i}]`, `CMake 目标名 ${lib} 无效`);
    }
  });
  for (const slot of ["send", "write"] as const) {
    const send = transport[slot];
    if (!mapping || (slot === "write") !== frame) {
      if (configured(send)) report("PROFILE_INVALID_CALL", `transport.${slot}`, "当前模式或通道不使用此发送配置");
    } else if (!send || !configured(send)) {
      report(frame ? "PROFILE_MISSING_WRITE" : "PROFILE_MISSING_SEND", `transport.${slot}`, "请配置已有发送函数");
    } else checkRef(send, `transport.${slot}`, slot, profile, report);
  }
  for (const key of ["crc8", "crc16", "seq"] as const) {
    const ref = transport[key];
    if (ref == null || ref === (key === "seq" ? "own" : "builtin")) continue;
    if (!mapping || !frame || typeof ref === "string") {
      report("PROFILE_INVALID_CALL", `transport.${key}`, "仅映射已有库的整帧通道可引用外部实现");
    } else checkRef(ref, `transport.${key}`, key, profile, report);
  }
  if (transport.send_ok != null) {
    if (!mapping || frame) report("PROFILE_INVALID_CALL", "transport.send_ok", "send_ok 仅适用于载荷发送表达式");
    else checkExpression(transport.send_ok, ["ret"], ["ret", "len"], "transport.send_ok", report);
  }
  if (mapping && !configured(runtime.robot_id)) report("PROFILE_MISSING_ROBOT_ID", "runtime.robot_id", "请配置机器人 ID 来源");
  if (configured(runtime.lock) !== configured(runtime.unlock)) {
    report("PROFILE_INVALID_CALL", "runtime.lock", "lock 和 unlock 必须成对配置");
  }
  for (const key of ["robot_id", "online", "now_ms", "port_ready", "lock", "unlock"] as const) {
    const ref = runtime[key];
    if (!ref || !configured(ref)) continue;
    if (mapping) checkRef(ref, `runtime.${key}`, key, profile, report);
    else report("PROFILE_INVALID_CALL", `runtime.${key}`, "公开 API 使用回调表，不指定外部调用");
  }
}

function checkGraph(
  flowId: string,
  graph: FlowGraph,
  profile: CodegenProfile,
  opts: NodePortOptions,
  graphicIds: Map<string, boolean>,
  names: Set<string>,
  diagnostics: CodegenDiagnostic[],
) {
  const issue = (code: string, nodeId: string | undefined, message: string) => diagnostics.push({
    code, severity: "error", location: `flows.${flowId}${nodeId ? `.${nodeId}` : ""}`, flowId, nodeId, message,
  });
  const { nodes, edges } = graph;
  if (!flowId.trim() || flowId.includes(".")) issue("PROFILE_NAME_CONFLICT", undefined, "图 ID 不能为空或包含点号");
  if (!nodes.length && !edges.length) return;
  const entries = nodes.filter((node) => node.kind === "api_entry");
  const isApi = profile.mode === "api";
  if (isApi && !entries.length) issue("FLOW_API_NO_ENTRY", undefined, "每张非空图需要一个公开入口");
  if (entries.length > 1) issue("FLOW_API_MULTI_ENTRY", entries[1].id, "一张图只能有一个公开入口");
  if (!isApi && entries.length) issue("FLOW_MAPPING_FORBIDS_API_ENTRY", entries[0].id, "映射模式不能包含 API 入口");
  if (isApi && !nodes.some((node) => node.kind === "graphic_sink")) {
    issue("FLOW_UNUSED_OUTPUT", entries[0]?.id, "公开入口缺少图元目标");
  }
  const ports = new Map<string, NodePorts>();
  const outgoing = new Map<string, string[]>();
  const degree = new Map<string, number>();
  for (const node of nodes) {
    const { id, kind, params, ref } = node;
    if (!id.trim() || id.includes(".") || ports.has(id)) issue("PROFILE_NAME_CONFLICT", id, "节点 ID 不能为空、重复或包含点号");
    const signature = getNodePorts(node, opts);
    ports.set(id, signature);
    degree.set(id, 0);
    switch (kind) {
      case "api_entry": {
        const { name, args } = params;
        if (!isCIdentifier(name) || name.startsWith("_") || names.has(`${profile.prefix}_${name}`)) {
          issue("PROFILE_NAME_CONFLICT", id, `入口名 ${name ?? ""} 无效或与现有名称冲突`);
        } else names.add(`${profile.prefix}_${name}`);
        if (!Array.isArray(args)) {
          issue("PROFILE_NAME_CONFLICT", id, "入口缺少参数声明 args");
          break;
        }
        const used = new Set<string>();
        for (const arg of args) {
          const key = arg?.name;
          if (!isCIdentifier(key) || used.has(key) || key === "int32_t" || generatedName(key, profile.prefix)
            || nodes.some((n) => n.kind === "code_fn" && n.ref === key)) {
            issue("PROFILE_NAME_CONFLICT", id, `入口参数名 ${arg?.name ?? ""} 无效或重复`);
          } else used.add(arg.name);
          if (!isFlowValueType(arg?.type)) issue("FLOW_TYPE_MISMATCH", id, `入口参数 ${arg?.name ?? ""} 类型无效`);
        }
        break;
      }
      case "const": {
        const { type, value } = params;
        if (!isFlowValueType(type)) issue("FLOW_TYPE_MISMATCH", id, `常量类型 ${type} 无效`);
        else if ((type === "text" && typeof value !== "string") || !["string", "number", "boolean"].includes(typeof value) || !validLiteral(type, String(value))) {
          issue("FLOW_INVALID_CONST", id, `常量不能表示为 ${type}`);
        }
        break;
      }
      case "session_state":
        if (!signature.outputs.length) issue("FLOW_UNKNOWN_SYMBOL", id, `未知会话状态 ${ref ?? ""}`);
        break;
      case "symbol_source":
      case "external_fn":
        if (isApi) issue("FLOW_API_FORBIDS_SYMBOL_SOURCE", id, "公开 API 不能读取宿主符号或调用已有库");
        else if (!signature.outputs.length) issue("FLOW_UNKNOWN_SYMBOL", id, `找不到匹配的符号 ${ref ?? ""}`);
        else if (kind === "external_fn" && profile.symbols.some((sym) => ref === `symbol:${sym.id}` && sym.ref.lang === "c" && sym.ref.call?.callee === "now_ms")) {
          issue("PROFILE_NAME_CONFLICT", id, "函数 now_ms 与同步函数的参数同名");
        }
        break;
      case "code_fn": {
        const fn = opts.codeFunctions?.[JSON.stringify([params.file, ref])];
        if (!fn) issue("FLOW_UNKNOWN_CODE_FN", id, `未找到函数 ${params.file ?? ""} / ${ref ?? ""}`);
        else if (!fn.wireable) issue("FLOW_UNWIREABLE_CODE_FN", id, fn.unsupportedReason ?? `函数 ${fn.name} 签名不支持连线`);
        else if (!isApi && ref === "now_ms") issue("PROFILE_NAME_CONFLICT", id, "函数 now_ms 与同步函数的参数同名");
        break;
      }
      case "graphic_sink":
        if (!graphicIds.get(JSON.stringify([params.frameId, params.graphicId]))) {
          issue("FLOW_UNKNOWN_SINK_TARGET", id, `目标 ${ref ?? ""} 无效、不唯一或不在导出范围内`);
        } else if (!signature.inputs.length) issue("FLOW_INVALID_SINK_FIELD", id, `图元不支持字段 ${params.field}`);
        break;
      default:
        issue("PROFILE_RECONFIGURE_REQUIRED", id, `不支持节点种类 ${kind}`);
    }
  }
  const seenEdges = new Set<string>();
  const connected = new Set<string>();
  for (const edge of edges) {
    const [src, output, extraFrom] = edge.from.split(".");
    const [dst, input, extraTo] = edge.to.split(".");
    if (edge.id != null) {
      if (!edge.id.trim() || seenEdges.has(edge.id)) issue("PROFILE_NAME_CONFLICT", dst, `连线 ID ${edge.id} 为空或重复`);
      seenEdges.add(edge.id);
    }
    const from = ports.get(src);
    const to = ports.get(dst);
    if (!from || !to) {
      issue("FLOW_MISSING_NODE", !from ? src : dst, `连线 ${edge.from} → ${edge.to} 找不到节点`);
      continue;
    }
    const source = from.outputs.find((port) => port.id === output);
    const target = to.inputs.find((port) => port.id === input);
    if (!source || !target || extraFrom != null || extraTo != null) {
      issue("FLOW_UNKNOWN_PORT", !source ? src : dst, `端口不存在或方向错误：${edge.from} → ${edge.to}`);
      continue;
    }
    if (connected.has(edge.to)) issue("FLOW_PORT_MULTI_IN", dst, `参数 ${input} 有多个来源`);
    connected.add(edge.to);
    if (!isPortTypeCompatible(source.type, target.type)) {
      issue("FLOW_TYPE_MISMATCH", dst, `参数 ${input} 不支持从 ${source.type} 转为 ${target.type}`);
    }
    const adjacent = outgoing.get(src);
    if (adjacent) adjacent.push(dst);
    else outgoing.set(src, [dst]);
    degree.set(dst, degree.get(dst)! + 1);
  }
  for (const node of nodes) {
    for (const port of ports.get(node.id)!.inputs) {
      if (!connected.has(`${node.id}.${port.id}`)) issue("FLOW_MISSING_INPUT", node.id, `参数 ${port.id} 未连接`);
    }
    if ((node.kind === "code_fn" || node.kind === "external_fn") && !outgoing.has(node.id)) {
      issue("FLOW_UNUSED_OUTPUT", node.id, `函数 ${node.ref ?? ""} 的返回值未接到目标`);
    }
  }
  // 一次拓扑遍历检查已有图，避免为每条边重复构建邻接表。
  const ready: string[] = [];
  for (const [id, count] of degree) if (count === 0) ready.push(id);
  for (const id of ready) {
    for (const dst of outgoing.get(id) ?? []) {
      const left = degree.get(dst)! - 1;
      degree.set(dst, left);
      if (left === 0) ready.push(dst);
    }
  }
  if (ready.length !== degree.size) {
    const cyclic = nodes.find((n) => degree.get(n.id)! > 0 && outgoing.has(n.id));
    issue("FLOW_CYCLE_DETECTED", cyclic?.id, "参数连线形成环路");
  }
}

/** 有工程上下文时，检查源码身份、目标范围及所有业务图；单独编辑配置时不猜目录。 */
export function validateProfileLightweight(
  profile: CodegenProfile,
  doc?: MkuiDocument,
  parsedFiles?: Record<string, ParsedCodeFile>,
): CodegenDiagnostic[] {
  const diagnostics: CodegenDiagnostic[] = [];
  const report: Report = (code, location, message) => diagnostics.push({ severity: "error", code, location, message });
  if (profile.schema > 2) report("PROFILE_UNSUPPORTED_SCHEMA", "schema", "此配置来自更高版本，请升级工具");
  if (profile.preset === "uicrm-legacy") report("PROFILE_RECONFIGURE_REQUIRED", "preset", "此配置需要重新配置");
  if (!isValidPrefix(profile.prefix)) report("PROFILE_INVALID_PREFIX", "prefix", `无效的生成符号前缀 ${profile.prefix}`);
  checkHost(profile, report);
  const symbols = new Set<string>();
  for (const [index, sym] of profile.symbols.entries()) {
    const path = `symbols[${index}]`;
    if (!isCIdentifier(sym.id)) report("PROFILE_INVALID_SYMBOL_ID", `${path}.id`, `符号 ID ${sym.id} 无效`);
    if (symbols.has(sym.id)) report("PROFILE_NAME_CONFLICT", `${path}.id`, `符号 ID ${sym.id} 重复`);
    symbols.add(sym.id);
    checkRef(sym.ref, `${path}.ref`, "symbol", profile, report);
  }
  const names = new Set(PUBLIC_NAMES.map((name) => `${profile.prefix}_${name}`));
  const paths: string[] = [];
  for (const file of Object.values(parsedFiles ?? {})) {
    const error = validateStoredPath(file.path, paths);
    if (error) diagnostics.push({ severity: "error", code: "PROFILE_INVALID_CODE_PATH", file: file.path, location: file.path, message: `${file.path}：${error}` });
    paths.push(file.path);
    diagnostics.push(...file.diagnostics);
    for (const fn of file.functions) {
      if (!isCIdentifier(fn.name) || names.has(fn.name) || fn.name.startsWith(`${profile.prefix}__`)) {
        diagnostics.push({ severity: "error", code: "PROFILE_NAME_CONFLICT", file: file.path, line: fn.startLine,
          location: `${file.path}:${fn.startLine}`, message: `外链函数 ${fn.name} 无效、重复或与生成名称冲突` });
      }
      names.add(fn.name);
    }
  }
  const hasDirect = profile.api.length > 0 || profile.bind.length > 0;
  const needsTargets = hasDirect || (parsedFiles && Object.values(profile.flows).some((graph) =>
    graph.nodes.some((node) => node.kind === "graphic_sink")));
  const targetTypes: Record<string, FlowValueType> = {};
  const direct = new Map<string, [string, string] | null>();
  const graphicIds = new Map<string, boolean>();
  if (doc) {
    const frameIds = new Set<string>();
    for (const frame of doc.frames) {
      if (profile.frames.length && !profile.frames.includes(frame.id) && !profile.frames.includes(frame.name)) continue;
      frameIds.add(frame.id);
      frameIds.add(frame.name);
      if (!needsTargets) continue;
      for (const g of frame.graphics) {
        const key = JSON.stringify([frame.id, g.id]);
        graphicIds.set(key, !graphicIds.has(key));
        if (!hasDirect) continue;
        for (const name of [g.figureName, g.varKey]) {
          if (!name) continue;
          direct.set(name, direct.has(name) ? null : [frame.id, g.id]);
          if (g.figureName === g.varKey) break;
        }
      }
    }
    for (const frame of profile.frames) {
      if (!frameIds.has(frame)) report("PROFILE_UNKNOWN_FRAME", "frames", `找不到画面 ${frame}`);
    }
    if (profile.start_frame && !frameIds.has(profile.start_frame)) report("PROFILE_UNKNOWN_FRAME", "start_frame", "起始画面不在导出范围内");
    if (needsTargets) {
      for (const option of collectGraphicTargetOptions(doc, profile.frames)) {
        targetTypes[JSON.stringify([option.frameId, option.graphicId, option.field])] = option.valueType;
      }
    }
  }
  function directTarget(target: string, location: string) {
    if (!doc) return;
    const dot = target.lastIndexOf(".");
    const ids = dot > 0 ? direct.get(target.slice(0, dot)) : null;
    if (!ids || dot === target.length - 1) {
      report("PROFILE_UNKNOWN_TARGET", location, `目标 ${target} 不存在或不唯一`);
      return;
    }
    const type = targetTypes[JSON.stringify([...ids, target.slice(dot + 1)])];
    if (!type) report("PROFILE_INVALID_TARGET_FIELD", location, `目标 ${target} 不支持此字段`);
    return type;
  }
  for (const [i, rule] of profile.bind.entries()) {
    directTarget(rule.target, `bind[${i}]`);
    checkRef(rule.source, `bind[${i}].source`, "bind", profile, report);
  }
  for (const [i, endpoint] of profile.api.entries()) {
    const name = `${profile.prefix}_${endpoint.name}`;
    if (!isCIdentifier(endpoint.name) || endpoint.name.startsWith("_") || names.has(name)) {
      report("PROFILE_NAME_CONFLICT", `api[${i}].name`, `接口名 ${endpoint.name} 无效或与现有名称冲突`);
    }
    names.add(name);
    const type = directTarget(endpoint.target, `api[${i}]`);
    if (type && !isPortTypeCompatible(endpoint.type, type)) report("FLOW_TYPE_MISMATCH", `api[${i}]`, `接口类型与 ${endpoint.target} 不匹配`);
  }
  if (doc && parsedFiles) {
    const opts = { symbols: profile.symbols, targetTypes, codeFunctions: indexCodeFunctions(parsedFiles) };
    for (const [id, graph] of Object.entries(profile.flows)) checkGraph(id, graph, profile, opts, graphicIds, names, diagnostics);
  }
  return diagnostics;
}
