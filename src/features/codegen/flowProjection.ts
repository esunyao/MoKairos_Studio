import type { Edge, Node } from "@xyflow/react";
import { PORT_TYPE_COLORS } from "@/domain/codegen/nodeRegistry";
import type { CodegenProfile } from "@/domain/codegen/types";
import { directSignature } from "./DirectBindings";
import { hostInvocation, hostRef, hostSlots, hostSources, newReference, type HostSlot } from "./HostBindings";
import { KIND_NAMES, nodePosition, symbolText, type BusinessGraph } from "./useBusinessGraph";

export type CanvasKind = "business" | "host" | "direct";
export interface CanvasPort {
  id: string;
  label: string;
  color?: string;
  missing?: boolean;
  source?: string;
}

export type CanvasNode = Node<{
  title: string;
  detail: string;
  category: string;
  inputs: CanvasPort[];
  outputs: CanvasPort[];
  error?: boolean;
  slot?: HostSlot;
  directIndex?: number;
}>;

export interface Projection {
  nodes: CanvasNode[];
  edges: Edge[];
}

function edge(source: string, sourceHandle: string, target: string, targetHandle: string, id?: string): Edge {
  return {
    id: id || JSON.stringify([source, sourceHandle, target, targetHandle]),
    source, sourceHandle, target, targetHandle,
    style: { strokeWidth: 2, stroke: "var(--mk-accent-primary)" },
  };
}

export function businessCanvas(model: BusinessGraph): Projection {
  const { graph, incoming } = model;
  const nodes = model.nodes.map(({ node, inputs, outputs, title, errors, target }, i) => {
    const [x, y] = nodePosition(graph, node, i);
    const detail = node.kind === "code_fn" ? String(node.params.file ?? "") : target?.label ?? node.label;
    return {
      id: node.id, type: "mokairos", position: { x, y },
      data: {
        title, detail: detail ? `${node.id} · ${detail}` : node.id, category: KIND_NAMES[node.kind], error: !!errors,
        inputs: inputs.map((port) => ({
          id: port.id, label: `${node.kind === "graphic_sink" ? node.params.field : port.id} · ${port.type}`,
          color: PORT_TYPE_COLORS[port.type], missing: !incoming.has(`${node.id}.${port.id}`),
        })),
        outputs: outputs.map((port) => ({
          id: port.id, label: `${port.id} · ${port.type}`, color: PORT_TYPE_COLORS[port.type],
        })),
      },
    };
  });
  const edges = graph.edges.filter((e) => !model.staleEdges.includes(e)).map((e) => {
    const [source, output] = e.from.split(".");
    const [target, input] = e.to.split(".");
    return edge(source, output, target, input, e.id);
  });
  return { nodes, edges };
}

const RETURNS: Record<HostSlot, string> = {
  send: "发送结果", write: "发送结果", robot_id: "uint16_t", online: "bool", now_ms: "uint32_t",
  port_ready: "bool", lock: "void", unlock: "void", crc8: "void", crc16: "void", seq: "uint8_t",
};

/** Source handles are view-only. The source string, never a React Flow ID, goes into the profile. */
export function hostCanvas(profile: CodegenProfile): Projection {
  const sources = new Map<string, CanvasPort>();
  const edges: Edge[] = [];
  const nodes: CanvasNode[] = [];
  let y = 0;
  for (const slot of hostSlots(profile)) {
    const send = slot === "send" || slot === "write";
    const required = send || slot === "robot_id";
    const ref = hostRef(profile, slot) ?? (required ? newReference(slot) : undefined);
    const args = ref?.call?.args ?? [];
    const inputs = args.map((arg, index) => {
      const options = hostSources(profile, slot, arg);
      for (const option of options) {
        if (!sources.has(option.value)) sources.set(option.value, {
          id: `value${sources.size}`, source: option.value, label: option.label,
        });
      }
      const id = arg.name && args.findIndex((a) => a.name === arg.name) === index ? arg.name : `#${index}`;
      const source = arg.source && sources.get(arg.source);
      const valid = !!source && options.some((o) => o.value === arg.source);
      if (valid) edges.push(edge("sources", source.id, slot, id));
      return { id, label: `${arg.name || "缺参数名"} · ${arg.type}`, missing: !valid };
    });
    const own = slot === "crc8" || slot === "crc16" || slot === "seq";
    const title = symbolText(ref) ? hostInvocation(profile, slot) : !ref && own ? "内置" : required ? "请配置" : "未配置";
    const result = ref?.call ? ref.call.result ?? RETURNS[slot] : send ? profile.transport.send_ok || "len 字节" : RETURNS[slot];
    nodes.push({
      id: slot, type: "mokairos", position: { x: 420, y }, deletable: false,
      data: {
        title: slot, category: required ? "必填" : "可选", slot,
        detail: `${title} → ${result}`,
        inputs, outputs: [], error: required && !symbolText(ref),
      },
    });
    y += 122 + 24 * inputs.length;
  }
  if (sources.size) nodes.push({
    id: "sources", type: "mokairos", position: { x: 0, y: 0 }, deletable: false,
    data: { title: "可用来源", category: "实参", detail: "常量和上下文在参数表中填写", inputs: [], outputs: [...sources.values()] },
  });
  return { nodes, edges };
}

export function directCanvas(profile: CodegenProfile): Projection {
  const rows = profile.mode === "api" ? profile.api : profile.bind;
  const nodes: CanvasNode[] = [];
  const edges: Edge[] = [];
  rows.forEach((row, i) => {
    const source = `source${i}`;
    const target = `target${i}`;
    const common = { type: "mokairos", deletable: false, connectable: false };
    nodes.push({
      ...common, id: source, position: { x: 0, y: i * 145 },
      data: {
        title: "source" in row ? symbolText(row.source) : row.name,
        detail: "source" in row ? (row.period_ms ? `${row.period_ms} ms` : "同步读取") : directSignature(profile.prefix, row),
        category: "source" in row ? "已有值" : "公开入口", inputs: [], outputs: [{ id: "out", label: "值" }], directIndex: i,
      },
    }, {
      ...common, id: target, position: { x: 380, y: i * 145 },
      data: { title: row.target, detail: "直接绑定", category: "图元字段", inputs: [{ id: "in", label: "值" }], outputs: [], directIndex: i },
    });
    edges.push({ ...edge(source, "out", target, "in"), deletable: false });
  });
  return { nodes, edges };
}
