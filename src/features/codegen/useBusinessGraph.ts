import { useMemo } from "react";
import { toast } from "@/components/ui/toast";
import {
  getNodePorts,
  indexCodeFunctions,
  replaceFlowNode,
  setInputSource,
  type FlowPortMeta,
} from "@/domain/codegen/nodeRegistry";
import {
  collectGraphicTargetOptions,
  type CodeFileLocation,
  type CodeFunctionInfo,
  type CodegenProfile,
  type DynamicTargetOption,
  type FlowGraph,
  type FlowNode,
  type FlowValueType,
  type SymbolRef,
} from "@/domain/codegen/types";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { useDocumentStore } from "@/stores/useDocumentStore";

export type OpenCodeFile = (file?: CodeFileLocation) => void;
export interface BusinessNode {
  node: FlowNode;
  title: string;
  code?: CodeFunctionInfo;
  target?: DynamicTargetOption;
  inputs: FlowPortMeta[];
  outputs: FlowPortMeta[];
  errors?: string[];
}

export interface BusinessGraph {
  id: string;
  flowIds: string[];
  graph: FlowGraph;
  profile: CodegenProfile;
  targets: DynamicTargetOption[];
  codeChoices: { value: string; label: string; path: string; name: string }[];
  incoming: Map<string, string>;
  destinations: Map<string, string[]>;
  nodes: BusinessNode[];
  sources: { value: string; label: string; nodeId: string; type: FlowValueType }[];
  byId: Map<string, BusinessNode>;
  staleEdges: FlowGraph["edges"];
  add: (partial: Omit<FlowNode, "id">) => string;
  change: (node: FlowNode, renames?: Record<string, string>) => void;
  connect: (to: string, from: string | null) => void;
  moveOrRemove: (removed: string[], positions?: Record<string, [number, number]>) => void;
}
export type EntryArg = { name: string; type: FlowValueType };
export const VALUE_TYPES: FlowValueType[] = ["float", "int32", "bool", "color", "text"];
export const KIND_NAMES: Record<string, string> = {
  api_entry: "公开入口",
  symbol_source: "已有值",
  external_fn: "已有函数",
  code_fn: "纯代码函数",
  const: "常量",
  session_state: "会话状态",
  graphic_sink: "图元字段",
};

const EMPTY_GRAPH: FlowGraph = { nodes: [], edges: [] };

export function entryArgs(node: FlowNode): EntryArg[] {
  return Array.isArray(node.params.args) ? node.params.args : [];
}

export function cType(prefix: string, type: FlowValueType) {
  return { int32: "int32_t", float: "float", bool: "int", color: `${prefix}_color_t`, text: "const char*" }[type];
}

export function symbolText(ref?: SymbolRef) {
  return ref?.call?.callee || ref?.symbol || ref?.expr || "";
}

export function targetKey(target: DynamicTargetOption) {
  return JSON.stringify([target.frameId, target.graphicId, target.field]);
}

export function nodePosition(graph: FlowGraph, node: FlowNode, index: number): [number, number] {
  return node.position ?? graph.layout?.[node.id] ?? [(index % 3) * 320, Math.floor(index / 3) * 170];
}

function nextPosition(graph: FlowGraph, kind: string): [number, number] {
  const x = kind === "graphic_sink" ? 640 : kind === "code_fn" || kind === "external_fn" ? 320 : 0;
  let y = 0;
  graph.nodes.forEach((node, i) => {
    const [left, top] = nodePosition(graph, node, i);
    if (Math.abs(left - x) < 250) y = Math.max(y, top + 160);
  });
  return [x, y];
}

function nodeTitle(node: FlowNode, profile: CodegenProfile) {
  switch (node.kind) {
    case "api_entry": return node.params.name ? `${profile.prefix}_${node.params.name}` : "未命名入口";
    case "symbol_source":
    case "external_fn": {
      const symbol = profile.symbols.find((s) => `symbol:${s.id}` === node.ref);
      return symbol ? symbol.label || symbolText(symbol.ref) || symbol.id : node.ref || "未选择声明";
    }
    case "const": return node.params.value == null ? "未填写常量" : JSON.stringify(node.params.value);
    default: return node.ref || KIND_NAMES[node.kind];
  }
}

export function reportBindingError(error: unknown) {
  toast.error("未修改绑定", { description: error instanceof Error ? error.message : String(error) });
}

/** The wizard and canvas resolve ports against exactly the same document and signatures. */
export function useBusinessGraph(): BusinessGraph {
  const doc = useDocumentStore((s) => s.doc);
  const profile = useCodegenStore((s) => s.profile);
  const parsed = useCodegenStore((s) => s.parsedFiles);
  const diagnostics = useCodegenStore((s) => s.previewDiagnostics);
  const activeId = useCodegenStore((s) => s.activeFlowId);
  const mutate = useCodegenStore((s) => s.mutateFlowGraph);
  const flowIds = Object.keys(profile.flows);
  const id = flowIds.includes(activeId) ? activeId : flowIds[0] ?? "main";
  const graph = profile.flows[id] ?? EMPTY_GRAPH;

  const targets = useMemo(() => collectGraphicTargetOptions(doc, profile.frames), [doc, profile.frames]);
  const { targetTypes, targetIndex } = useMemo(() => {
    const targetTypes: Record<string, FlowValueType> = {};
    const targetIndex = new Map<string, DynamicTargetOption>();
    for (const target of targets) {
      const key = targetKey(target);
      targetTypes[key] = target.valueType;
      targetIndex.set(key, target);
    }
    return { targetTypes, targetIndex };
  }, [targets]);
  const codeFunctions = useMemo(() => indexCodeFunctions(parsed), [parsed]);
  const codeChoices = useMemo(() => {
    const options: BusinessGraph["codeChoices"] = [];
    for (const { path, functions } of Object.values(parsed)) {
      for (const fn of functions) {
        if (!fn.wireable) continue;
        const value = JSON.stringify([path, fn.name]);
        if (fn === codeFunctions[value]) options.push({ value, label: `${fn.name} · ${path}`, path, name: fn.name });
      }
    }
    return options;
  }, [parsed, codeFunctions]);
  const opts = useMemo(() => ({ symbols: profile.symbols, targetTypes, codeFunctions }), [profile.symbols, targetTypes, codeFunctions]);
  const catalog = useMemo(() => {
    const incoming = new Map<string, string>();
    const destinations = new Map<string, string[]>();
    for (const { from, to } of graph.edges) {
      incoming.set(to, from);
      const list = destinations.get(from);
      if (list) list.push(to);
      else destinations.set(from, [to]);
    }
    const errors = new Map<string, string[]>();
    for (const d of diagnostics) {
      if (d.flowId !== id || !d.nodeId || d.severity !== "error") continue;
      const list = errors.get(d.nodeId);
      if (list) list.push(d.message);
      else errors.set(d.nodeId, [d.message]);
    }
    const nodes = graph.nodes.map((node) => {
      const { inputs, outputs } = getNodePorts(node, opts);
      const code = node.kind === "code_fn" ? codeFunctions[JSON.stringify([node.params.file, node.ref])] : undefined;
      const target = node.kind === "graphic_sink"
        ? targetIndex.get(JSON.stringify([node.params.frameId, node.params.graphicId, node.params.field])) : undefined;
      const title = target?.target ?? nodeTitle(node, profile);
      return { node, title, code, target, inputs, outputs, errors: errors.get(node.id) };
    });
    const sources = nodes.flatMap(({ node, outputs, title }) => outputs.map((port) => ({
      value: `${node.id}.${port.id}`,
      label: `${title}${node.kind === "api_entry" ? `.${port.id}` : ""} · ${port.type} (${node.id})`,
      nodeId: node.id,
      type: port.type,
    })));
    const byId = new Map(nodes.map((item) => [item.node.id, item]));
    const outputIds = new Set(sources.map((source) => source.value));
    const inputIds = new Set(nodes.flatMap(({ inputs, node }) => inputs.map(({ id: port }) => `${node.id}.${port}`)));
    const staleEdges = graph.edges.filter((e) => !inputIds.has(e.to) || !outputIds.has(e.from));
    return { incoming, destinations, nodes, sources, byId, staleEdges };
  }, [graph, id, opts, diagnostics, profile, codeFunctions, targetIndex]);

  function add(partial: Omit<FlowNode, "id">) {
    let n = graph.nodes.length + 1;
    while (catalog.byId.has(`n${n}`)) n++;
    const node: FlowNode = { id: `n${n}`, position: nextPosition(graph, partial.kind), ...partial };
    mutate(id, (g) => ({ ...g, nodes: [...g.nodes, node] }));
    return node.id;
  }

  function change(next: FlowNode, renames?: Record<string, string>) {
    try {
      mutate(id, (g) => replaceFlowNode(g, next, opts, renames));
    } catch (error) {
      reportBindingError(error);
    }
  }

  function connect(to: string, from: string | null) {
    if (from !== null && catalog.incoming.get(to) === from && graph.edges.filter((e) => e.to === to).length === 1) return;
    try {
      mutate(id, (g) => setInputSource(g, to, from, opts));
    } catch (error) {
      reportBindingError(error);
    }
  }

  function moveOrRemove(removedIds: string[], positions: Record<string, [number, number]> = {}) {
    const removed = new Set(removedIds);
    mutate(id, (g) => {
      const layout = g.layout && removed.size ? { ...g.layout } : g.layout;
      if (layout) for (const key of removed) delete layout[key];
      return {
        ...g,
        layout,
        nodes: g.nodes.filter((n) => !removed.has(n.id)).map((n) =>
          positions[n.id] ? { ...n, position: positions[n.id] } : n),
        edges: removed.size ? g.edges.filter((e) => !removed.has(e.from.split(".")[0]) && !removed.has(e.to.split(".")[0])) : g.edges,
      };
    });
  }

  return { id, flowIds, graph, profile, targets, codeChoices, ...catalog, add, change, connect, moveOrRemove };
}
