import type {
  CodeFunctionInfo,
  FlowEdge,
  FlowGraph,
  FlowNode,
  FlowValueType,
  ParsedCodeFile,
  SymbolDecl,
} from "./types";

export interface FlowPortMeta {
  id: string;
  label: string;
  type: FlowValueType;
}

export interface NodePorts {
  inputs: FlowPortMeta[];
  outputs: FlowPortMeta[];
}

export interface NodePortOptions {
  symbols?: SymbolDecl[];
  codeFunctions?: Record<string, CodeFunctionInfo>;
  targetTypes?: Record<string, FlowValueType>;
}

export const PORT_TYPE_COLORS: Record<FlowValueType, string> = {
  int32: "#38bdf8",
  float: "#22c55e",
  bool: "#f59e0b",
  color: "#c084fc",
  text: "#f472b6",
};

export function isFlowValueType(value: unknown): value is FlowValueType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PORT_TYPE_COLORS, value);
}

export function isPortTypeCompatible(source: FlowValueType, target: FlowValueType): boolean {
  return source === target || (source === "int32" && target === "float");
}

/** 以文件和函数名共同定位，重名的外链定义由预检报错，不取最后一个覆盖。 */
export function indexCodeFunctions(parsedFiles: Record<string, ParsedCodeFile>): Record<string, CodeFunctionInfo> {
  const index: Record<string, CodeFunctionInfo> = {};
  for (const file of Object.values(parsedFiles)) {
    for (const fn of file.functions) index[JSON.stringify([file.path, fn.name])] ??= fn;
  }
  return index;
}

function namedPorts(args: unknown): FlowPortMeta[] {
  if (!Array.isArray(args)) return [];
  const ports: FlowPortMeta[] = [];
  for (const arg of args) {
    if (typeof arg?.name === "string" && arg.name && isFlowValueType(arg.type)) {
      ports.push({ id: arg.name, label: arg.name, type: arg.type });
    }
  }
  return ports;
}

/** 签名唯一决定端口。失效引用不猜类型、参数序号或备用目标。 */
export function getNodePorts(
  node: FlowNode,
  opts?: NodePortOptions,
): NodePorts {
  const inputs: FlowPortMeta[] = [];
  const outputs: FlowPortMeta[] = [];
  switch (node.kind) {
    case "symbol_source":
    case "external_fn": {
      const symbol = opts?.symbols?.find((s) => node.ref === `symbol:${s.id}`);
      if (!symbol || Boolean(symbol.ref.call) !== (node.kind === "external_fn")) break;
      outputs.push({ id: "out", label: symbol.label || symbol.id, type: symbol.type });
      return { inputs: namedPorts(symbol.ref.call?.args), outputs };
    }
    case "api_entry":
      return { inputs, outputs: namedPorts(node.params.args) };
    case "const":
      if (isFlowValueType(node.params.type)) {
        outputs.push({ id: "out", label: "常量", type: node.params.type });
      }
      break;
    case "session_state":
      if (node.ref === "robot_id" || node.ref === "is_ready") {
        outputs.push({ id: "out", label: node.ref, type: node.ref === "robot_id" ? "int32" : "bool" });
      }
      break;
    case "code_fn": {
      const fn = opts?.codeFunctions?.[JSON.stringify([node.params.file, node.ref])];
      if (!fn?.wireable || !fn.portReturn) break;
      for (const p of fn.params) {
        if (p.name && p.portType) inputs.push({ id: p.name, label: p.name, type: p.portType });
      }
      outputs.push({ id: "out", label: fn.returnType, type: fn.portReturn });
      break;
    }
    case "graphic_sink": {
      const { frameId, graphicId, field } = node.params;
      const type = opts?.targetTypes?.[JSON.stringify([frameId, graphicId, field])];
      if (type) inputs.push({ id: "in", label: node.ref || String(field), type });
      break;
    }
  }
  return { inputs, outputs };
}

/** 若终点已可达起点，再连这条边就会成环。 */
export function wouldCreateCycle(graph: FlowGraph, fromNode: string, toNode: string): boolean {
  if (fromNode === toNode) return true;
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const src = e.from.split(".")[0];
    const dst = e.to.split(".")[0];
    const list = adj.get(src);
    if (list) list.push(dst);
    else adj.set(src, [dst]);
  }
  const reachable = new Set([toNode]);
  for (const id of reachable) {
    for (const next of adj.get(id) ?? []) {
      if (next === fromNode) return true;
      reachable.add(next);
    }
  }
  return false;
}

export function validateFlowEdgeCandidate(
  graph: FlowGraph,
  edge: FlowEdge,
  opts?: NodePortOptions,
): { valid: boolean; reason?: string } {
  const [srcId, srcPort, extraFrom] = edge.from.split(".");
  const [dstId, dstPort, extraTo] = edge.to.split(".");
  if (!srcId || !dstId || !srcPort || !dstPort || extraFrom != null || extraTo != null) {
    return { valid: false, reason: "端口必须为 节点ID.端口名" };
  }
  const src = graph.nodes.find((n) => n.id === srcId);
  const dst = graph.nodes.find((n) => n.id === dstId);
  if (!src || !dst) return { valid: false, reason: "找不到起止节点" };
  if (graph.edges.some((e) => e.to === edge.to)) {
    return { valid: false, reason: `输入 ${edge.to} 只能有一个来源` };
  }
  if (wouldCreateCycle(graph, srcId, dstId)) return { valid: false, reason: "连线会形成环路" };
  const output = getNodePorts(src, opts).outputs.find((p) => p.id === srcPort);
  const input = getNodePorts(dst, opts).inputs.find((p) => p.id === dstPort);
  if (!output || !input) return { valid: false, reason: "端口不存在或方向错误" };
  if (!isPortTypeCompatible(output.type, input.type)) {
    return { valid: false, reason: `类型不匹配：${output.type} 不能直接连接到 ${input.type}` };
  }
  return { valid: true };
}

/** 参数表和画布共用的原子换源；校验失败时调用者仍持有完整原图。 */
export function setInputSource(graph: FlowGraph, to: string, from: string | null, opts?: NodePortOptions): FlowGraph {
  const prev = graph.edges.find((edge) => edge.to === to);
  if (!prev && from === null) return graph;
  if (prev?.from === from && !graph.edges.some((edge) => edge !== prev && edge.to === to)) return graph;
  const next = { ...graph, edges: graph.edges.filter((edge) => edge.to !== to) };
  if (from !== null) {
    const edge = { from, to };
    const check = validateFlowEdgeCandidate(next, edge, opts);
    if (!check.valid) throw new Error(check.reason);
    next.edges.push(edge);
  }
  return next;
}

/** 按名称保留同型端口。只有明确的手动改名才允许改写端点。 */
export function reconcileNodePorts(
  graph: FlowGraph,
  next: FlowNode,
  before: NodePortOptions,
  after: NodePortOptions,
  renames?: Record<string, string>,
): FlowGraph {
  const index = graph.nodes.findIndex((n) => n.id === next.id);
  if (index < 0) throw new Error(`节点 ${next.id} 不存在`);
  const prev = graph.nodes[index];
  const oldPorts = getNodePorts(prev, before);
  const newPorts = getNodePorts(next, after);
  const prefix = `${next.id}.`;
  function endpoint(value: string, side: "inputs" | "outputs"): string | null {
    if (!value.startsWith(prefix)) return value;
    const name = value.slice(prefix.length);
    const isArg = side === "inputs" || next.kind === "api_entry";
    const renamed = isArg && renames && Object.prototype.hasOwnProperty.call(renames, name) ? renames[name] : name;
    const oldPort = oldPorts[side].find((p) => p.id === name);
    const port = newPorts[side].find((p) => p.id === renamed);
    if (!port || oldPort?.type !== port.type) return null;
    return renamed === name ? value : `${prefix}${renamed}`;
  }
  let edges: FlowEdge[] | undefined;
  graph.edges.forEach((edge, i) => {
    const from = endpoint(edge.from, "outputs");
    const to = endpoint(edge.to, "inputs");
    if (edge.from === from && edge.to === to) edges?.push(edge);
    else {
      edges ??= graph.edges.slice(0, i);
      if (from && to) edges.push({ ...edge, from, to });
    }
  });
  if (prev === next && !edges) return graph;
  const nodes = prev === next ? graph.nodes : graph.nodes.slice();
  if (prev !== next) nodes[index] = next;
  return { ...graph, nodes, edges: edges ?? graph.edges };
}

export function replaceFlowNode(
  graph: FlowGraph,
  next: FlowNode,
  opts: NodePortOptions,
  renames?: Record<string, string>,
): FlowGraph {
  return reconcileNodePorts(graph, next, opts, opts, renames);
}
