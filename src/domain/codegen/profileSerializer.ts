import { indexCodeFunctions, reconcileNodePorts } from "./nodeRegistry";
import { isValidCallSource } from "./profileValidation";
import type {
  CodegenPresetInfo,
  CodegenProfile,
  FlowGraph,
  ModeOrRef,
  ParsedCodeFile,
  SymbolDecl,
  SymbolRef,
} from "./types";

export { parseCFileFallback } from "./cFileParser";
export { isValidCallSource, isValidPrefix, validateCodePath, validateProfileLightweight } from "./profileValidation";

/**
 * CodegenProfile ↔ TOML 确定性序列化、UTF-8 切片与浏览器预览期轻量校验/预设兜底
 */

export function createDefaultProfile(): CodegenProfile {
  return {
    schema: 2,
    preset: "generic-c",
    base: "official",
    mode: "api",
    prefix: "mk_hud",
    cpp_wrapper: false,
    text_encoding: "utf8",
    frames: [],
    custom_hooks: false,
    libraries: [],
    symbols: [],
    transport: {
      kind: "payload",
      crc8: "builtin",
      crc16: "builtin",
      seq: "own",
      max_frame: 128,
    },
    runtime: {
      min_interval_ms: 34,
      clear_layers_on_start: false,
    },
    bind: [],
    api: [],
    flows: {},
  };
}

const apiProfile = createDefaultProfile();
const mappingProfile: CodegenProfile = { ...createDefaultProfile(), preset: "generic-mapping", mode: "mapping" };
export const DEFAULT_GENERIC_C_TOML = serializeProfileToToml(apiProfile);
export const BUILTIN_PRESETS_FALLBACK: CodegenPresetInfo[] = [
  {
    id: "generic-c",
    name: "公开 API",
    description: "业务把数据传给 UI，通过回调表接入已有实例。",
    mode: "api",
    transportKind: "payload",
    profileToml: DEFAULT_GENERIC_C_TOML,
    profile: apiProfile,
  },
  {
    id: "generic-mapping",
    name: "映射已有库",
    description: "UI 按节拍读取已有对象，需指定发送与机器人 ID 来源。",
    mode: "mapping",
    transportKind: "payload",
    profileToml: serializeProfileToToml(mappingProfile),
    profile: mappingProfile,
  },
];

function quoteStr(s: string): string {
  return JSON.stringify(s).replace(/\x7f/g, "\\u007f");
}

function formatSymbolRefInline(ref: SymbolRef): string {
  const parts: string[] = [];
  if (ref.symbol) parts.push(`symbol = ${quoteStr(ref.symbol)}`);
  if (ref.expr) parts.push(`expr = ${quoteStr(ref.expr)}`);
  if (ref.call) parts.push(`call = ${toTomlValue(ref.call)}`);
  parts.push(`lang = ${quoteStr(ref.lang || "c")}`);
  if (ref.include && ref.include.trim() !== "") {
    parts.push(`include = ${quoteStr(ref.include.trim())}`);
  }
  if (ref.decl && ref.decl.trim() !== "") {
    parts.push(`decl = ${quoteStr(ref.decl.trim())}`);
  }
  if (ref.optional) {
    parts.push("optional = true");
  }
  return `{ ${parts.join(", ")} }`;
}

function formatModeOrRef(val: ModeOrRef | undefined, fallback: string): string {
  if (!val) return quoteStr(fallback);
  if (typeof val === "string") return quoteStr(val);
  return formatSymbolRefInline(val);
}

function formatTomlKey(k: string): string {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : quoteStr(k);
}

function toTomlValue(val: unknown): string {
  if (val === null || val === undefined) return '""';
  if (typeof val === "string") return quoteStr(val);
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : '""';
  if (typeof val === "boolean") return val ? "true" : "false";
  if (Array.isArray(val)) {
    return `[${val.map((item) => toTomlValue(item)).join(", ")}]`;
  }
  if (typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>)
      .filter(([, v]) => v != null)
      .map(([k, v]) => `${formatTomlKey(k)} = ${toTomlValue(v)}`);
    return `{ ${entries.join(", ")} }`;
  }
  return '""';
}

export function serializeProfileToToml(profile: CodegenProfile): string {
  const lines: string[] = [];
  lines.push("schema = 2");
  if (profile.preset) lines.push(`preset = ${quoteStr(profile.preset)}`);
  lines.push(`base = ${quoteStr(profile.base || "official")}`);
  lines.push(`mode = ${quoteStr(profile.mode)}`);
  lines.push(`prefix = ${quoteStr(profile.prefix)}`);
  lines.push(`cpp_wrapper = ${profile.cpp_wrapper ? "true" : "false"}`);
  lines.push(`text_encoding = ${quoteStr(profile.text_encoding || "utf8")}`);
  lines.push(`frames = [${(profile.frames ?? []).map(quoteStr).join(", ")}]`);
  if (profile.start_frame) {
    lines.push(`start_frame = ${quoteStr(profile.start_frame)}`);
  }
  lines.push(`custom_hooks = ${profile.custom_hooks ? "true" : "false"}`);
  lines.push(`libraries = ${toTomlValue([...new Set(profile.libraries)])}`);
  lines.push("");

  for (const sym of profile.symbols ?? []) {
    lines.push("[[symbols]]");
    lines.push(`id = ${quoteStr(sym.id)}`);
    lines.push(`label = ${quoteStr(sym.label)}`);
    lines.push(`type = ${quoteStr(sym.type)}`);
    lines.push(`ref = ${formatSymbolRefInline(sym.ref)}`);
    lines.push("");
  }

  lines.push("[transport]");
  lines.push(`kind = ${quoteStr(profile.transport.kind)}`);
  const { send, send_ok, write, crc8, crc16, seq, kind } = profile.transport;
  if (send) lines.push(`send = ${formatSymbolRefInline(send)}`);
  if (send_ok != null) lines.push(`send_ok = ${quoteStr(send_ok)}`);
  if (write) lines.push(`write = ${formatSymbolRefInline(write)}`);
  if (kind === "frame" || (crc8 && crc8 !== "builtin")) lines.push(`crc8 = ${formatModeOrRef(crc8, "builtin")}`);
  if (kind === "frame" || (crc16 && crc16 !== "builtin")) lines.push(`crc16 = ${formatModeOrRef(crc16, "builtin")}`);
  if (kind === "frame" || (seq && seq !== "own")) lines.push(`seq = ${formatModeOrRef(seq, "own")}`);
  lines.push(`max_frame = ${profile.transport.max_frame ?? 128}`);
  lines.push("");

  lines.push("[runtime]");
  lines.push(`min_interval_ms = ${profile.runtime.min_interval_ms ?? 34}`);
  lines.push(`clear_layers_on_start = ${profile.runtime.clear_layers_on_start ? "true" : "false"}`);
  for (const key of ["robot_id", "online", "now_ms", "port_ready", "lock", "unlock"] as const) {
    const val = profile.runtime[key];
    if (val) {
      lines.push(`${key} = ${formatSymbolRefInline(val)}`);
    }
  }
  lines.push("");

  for (const b of profile.bind ?? []) {
    lines.push("[[bind]]");
    lines.push(`target = ${quoteStr(b.target)}`);
    lines.push(`source = ${formatSymbolRefInline(b.source)}`);
    if (b.flow) lines.push(`flow = ${quoteStr(b.flow)}`);
    if (b.period_ms != null) lines.push(`period_ms = ${b.period_ms}`);
    lines.push(`on_change = ${b.on_change === false ? "false" : "true"}`);
    lines.push("");
  }

  for (const ep of profile.api ?? []) {
    lines.push("[[api]]");
    lines.push(`target = ${quoteStr(ep.target)}`);
    lines.push(`name = ${quoteStr(ep.name)}`);
    lines.push(`type = ${quoteStr(ep.type)}`);
    lines.push(`group = ${quoteStr(ep.group)}`);
    lines.push(`public = ${ep.public ? "true" : "false"}`);
    lines.push("");
  }

  for (const [flowId, graph] of Object.entries(profile.flows ?? {})) {
    lines.push(`[flows.${formatTomlKey(flowId)}]`);
    const nodesToml = graph.nodes.map((n) => {
      const fields: string[] = [
        `id = ${quoteStr(n.id)}`,
        `kind = ${quoteStr(n.kind)}`,
      ];
      if (n.ref != null) fields.push(`ref = ${quoteStr(n.ref)}`);
      if (n.label != null) fields.push(`label = ${quoteStr(n.label)}`);
      fields.push(`params = ${toTomlValue(n.params ?? {})}`);
      if (n.position) fields.push(`position = [${n.position[0]}, ${n.position[1]}]`);
      return `{ ${fields.join(", ")} }`;
    });
    const edgesToml = graph.edges.map((e) => {
      const fields: string[] = [];
      if (e.id != null) fields.push(`id = ${quoteStr(e.id)}`);
      fields.push(`from = ${quoteStr(e.from)}`);
      fields.push(`to = ${quoteStr(e.to)}`);
      return `{ ${fields.join(", ")} }`;
    });
    lines.push(`nodes = [\n  ${nodesToml.join(",\n  ")}\n]`);
    lines.push(`edges = [\n  ${edgesToml.join(",\n  ")}\n]`);
    if (graph.layout && Object.keys(graph.layout).length) lines.push(`layout = ${toTomlValue(graph.layout)}`);
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function normalizeSymbolRef(raw?: Partial<SymbolRef>): SymbolRef {
  return {
    symbol: raw?.symbol,
    expr: raw?.expr,
    call: raw?.call,
    lang: raw?.lang ?? "c",
    include: raw?.include,
    decl: raw?.decl,
    optional: raw?.optional,
  };
}

/** 多张图共享同一签名目录；仅在实际修改端点时才替换图及其所属配置。 */
function mapChangedFlows(profile: CodegenProfile, update: (graph: FlowGraph) => FlowGraph): CodegenProfile {
  let flows: CodegenProfile["flows"] | undefined;
  for (const [id, graph] of Object.entries(profile.flows)) {
    const next = update(graph);
    if (next !== graph) {
      flows ??= { ...profile.flows };
      flows[id] = next;
    }
  }
  return flows ? { ...profile, flows } : profile;
}

/** 初次解析没有旧签名，不能把归档中尚未加载的连线误当成失效端口。 */
export function reconcileCodeSignatures(
  profile: CodegenProfile,
  before: Record<string, ParsedCodeFile>,
  after: Record<string, ParsedCodeFile>,
): CodegenProfile {
  if (before === after) return profile;
  const prev = { codeFunctions: indexCodeFunctions(before) };
  const next = { codeFunctions: indexCodeFunctions(after) };
  return mapChangedFlows(profile, (graph) => {
    let result = graph;
    for (const node of graph.nodes) {
      if (node.kind !== "code_fn") continue;
      const key = JSON.stringify([node.params.file, node.ref]);
      if (!prev.codeFunctions[key] || prev.codeFunctions[key] === next.codeFunctions[key]) continue;
      result = reconcileNodePorts(result, node, prev, next);
    }
    return result;
  });
}

/** 编辑必须携带原 ID，防止同名新增或改名静默覆盖其他声明。 */
export function updateProfileSymbol(
  profile: CodegenProfile,
  nextSym: SymbolDecl,
  originalId?: string,
  renames?: Record<string, string>,
): CodegenProfile {
  const index = profile.symbols.findIndex((s) => s.id === originalId);
  if (profile.symbols.some((s, i) => s.id === nextSym.id && i !== index)) {
    throw new Error(`符号 ID ${nextSym.id} 已存在`);
  }
  if (index < 0) {
    if (originalId != null) throw new Error(`原符号 ${originalId} 不存在`);
    return { ...profile, symbols: [...profile.symbols, nextSym] };
  }
  const symbols = profile.symbols.slice();
  symbols[index] = nextSym;
  return reconcileSymbols(profile, symbols, profile.symbols[index].id, nextSym.id, renames);
}

/** 删除符号不会删除节点，失效节点仍可在两页重新选择来源。 */
export function deleteProfileSymbol(profile: CodegenProfile, id: string): CodegenProfile {
  const symbols = profile.symbols.filter((s) => s.id !== id);
  return symbols.length === profile.symbols.length ? profile : reconcileSymbols(profile, symbols, id, id);
}

function reconcileSymbols(
  profile: CodegenProfile,
  symbols: SymbolDecl[],
  originalId: string,
  nextId: string,
  renames?: Record<string, string>,
): CodegenProfile {
  const oldRef = `symbol:${originalId}`;
  const newRef = `symbol:${nextId}`;
  const updated = mapChangedFlows({ ...profile, symbols }, (graph) => {
    let result = graph;
    for (const node of graph.nodes) {
      if ((node.kind !== "symbol_source" && node.kind !== "external_fn") || node.ref !== oldRef) continue;
      const next = oldRef === newRef ? node : { ...node, ref: newRef };
      result = reconcileNodePorts(result, next, profile, { symbols }, renames);
    }
    return result;
  });

  // 宿主调用只引用值符号；语言或类型不再相容时保留参数并清空来源。
  function patchRef(slot: string, ref: ModeOrRef | undefined): SymbolRef | undefined {
    if (!ref || typeof ref === "string" || !ref.call) return;
    const call = ref.call;
    let args: typeof call.args | undefined;
    for (const [i, arg] of call.args.entries()) {
      if (arg.source !== oldRef) continue;
      const candidate = { ...arg, source: newRef };
      const source = isValidCallSource(slot, candidate, ref.lang, symbols) ? newRef : undefined;
      if (source === oldRef) continue;
      args ??= call.args.slice();
      args[i] = { ...arg, source };
    }
    return args && { ...ref, call: { ...call, args } };
  }
  for (const slot of ["robot_id", "online", "now_ms", "port_ready", "lock", "unlock"] as const) {
    const ref = patchRef(slot, profile.runtime[slot]);
    if (ref) updated.runtime = { ...updated.runtime, [slot]: ref };
  }
  for (const slot of ["send", "write", "seq", "crc8", "crc16"] as const) {
    const ref = patchRef(slot, profile.transport[slot]);
    if (ref) updated.transport = { ...updated.transport, [slot]: ref };
  }
  return updated;
}

/** 按 UTF-8 字节偏移安全切片（兼容含中文注释的 C/C++ 文件与 Rust AST byte offset） */
export function sliceUtf8Bytes(text: string, startByte: number, endByte: number): string {
  const bytes = new TextEncoder().encode(text);
  const start = Math.max(0, Math.min(startByte, bytes.length));
  const end = Math.max(start, Math.min(endByte, bytes.length));
  return new TextDecoder().decode(bytes.subarray(start, end));
}

