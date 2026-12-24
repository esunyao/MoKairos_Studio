import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background, Controls, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider,
  useReactFlow, useUpdateNodeInternals,
  type Connection, type Edge, type NodeProps, type OnEdgesChange, type OnNodesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Code2, Copy, Maximize2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ContextMenu, type ContextMenuState } from "@/components/ui/ContextMenu";
import { SimpleSelect } from "@/components/ui/Controls";
import { cn } from "@/components/ui/cn";
import {
  applyFlowEdgeChangeset, applyFlowNodeChangeset, flowNodeRuntimeKey, type NodeRuntimeMeta,
} from "@/domain/codegen/flowCanvasState";
import { useAppStore } from "@/stores/useAppStore";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { BusinessRows } from "./BindingRows";
import { DirectBindings } from "./DirectBindings";
import { HostBindings, hostRef, hostSlots, hostSources, newReference, setHostSource } from "./HostBindings";
import {
  businessCanvas, directCanvas, hostCanvas, type CanvasKind, type CanvasNode, type CanvasPort, type Projection,
} from "./flowProjection";
import { reportBindingError, useBusinessGraph, type BusinessGraph, type OpenCodeFile } from "./useBusinessGraph";

interface FlowTabProps {
  onOpenCodeFile: OpenCodeFile;
  focusNode?: { id: string; nonce: number };
}

function Handles({ ports, output, connectable }: { ports: CanvasPort[]; output: boolean; connectable: boolean }) {
  return <div className={cn("min-w-0 space-y-1.5", output && "ml-auto text-right")}>
    {ports.map((port, i) => (
      <div key={`${port.id}:${i}`} className="relative px-1 text-[11px]">
        <Handle type={output ? "source" : "target"} position={output ? Position.Right : Position.Left}
          id={port.id} isConnectable={connectable}
          style={{
            [output ? "right" : "left"]: -14, width: 10, height: 10,
            background: port.color ?? "var(--mk-accent-primary)",
            border: "1.5px solid var(--mk-bg-panel)",
          }} />
        <span className={cn("block truncate font-mono", port.missing ? "text-[var(--mk-status-error)]" : "text-[var(--mk-text-secondary)]")} title={port.label}>
          {port.label}
        </span>
      </div>
    ))}
  </div>;
}

function MokairosFlowNodeCard({ id, data, selected, isConnectable }: NodeProps<CanvasNode>) {
  const update = useUpdateNodeInternals();
  const { inputs, outputs, title, detail, category } = data;
  const signature = JSON.stringify([inputs, outputs]);
  useEffect(() => { update(id); }, [id, signature, update]);
  const error = data.error || inputs.some((port) => port.missing);
  return <div className={cn(
    "w-[244px] rounded-[var(--mk-radius-md)] border bg-[var(--mk-bg-panel)] shadow-md transition-colors",
    error ? "border-[var(--mk-status-error)]" : "border-[var(--mk-border-strong)]",
    selected && "ring-2 ring-[var(--mk-accent-primary)]",
  )}>
    <div className="flex items-center justify-between gap-2 rounded-t-[var(--mk-radius-md)] border-b border-[var(--mk-border-subtle)] bg-[var(--mk-bg-surface)] px-2.5 py-1.5">
      <span title={title} className="truncate text-xs font-semibold text-[var(--mk-text-primary)]">{title}</span>
      <span className="shrink-0 text-[10px] text-[var(--mk-text-muted)]">{category}</span>
    </div>
    <div className="truncate px-2.5 py-1 font-mono text-[10px] text-[var(--mk-text-muted)]" title={detail}>{detail}</div>
    {(inputs.length > 0 || outputs.length > 0) && <div className="flex justify-between gap-2 px-2.5 pb-2 pt-1">
      <Handles ports={inputs} output={false} connectable={isConnectable} />
      <Handles ports={outputs} output connectable={isConnectable} />
    </div>}
  </div>;
}

const NODE_TYPES = { mokairos: MokairosFlowNodeCard };

interface CanvasProps {
  model: BusinessGraph;
  kind: CanvasKind;
  projection: Projection;
  selected: string | null;
  onSelect: (id: string | null) => void;
  focus?: { id: string; nonce: number };
  onOpenCodeFile: OpenCodeFile;
}

function Canvas({ model, kind, projection, selected, onSelect, focus, onOpenCodeFile }: CanvasProps) {
  const theme = useAppStore((s) => s.theme);
  const update = useCodegenStore((s) => s.updateProfile);
  const { fitView, viewportInitialized } = useReactFlow<CanvasNode>();
  const [runtime, setRuntime] = useState<Record<string, NodeRuntimeMeta>>({});
  const [positions, setPositions] = useState<Record<string, [number, number]>>({});
  const [selectedEdges, selectEdges] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const flowId = kind === "business" ? model.id : kind;
  const previousSize = useRef(0);
  const nodes = useMemo(() => projection.nodes.map((node) => {
    const meta = runtime[flowNodeRuntimeKey(flowId, node.id)];
    const local = positions[node.id];
    return {
      ...node, selected: node.id === selected,
      position: meta?.dragPosition ?? (local ? { x: local[0], y: local[1] } : node.position),
      measured: meta?.measured, width: meta?.width, height: meta?.height,
      dragging: meta?.dragging, resizing: meta?.resizing,
    };
  }), [projection.nodes, runtime, flowId, positions, selected]);
  const edges = useMemo(() => projection.edges.map((e) => ({
    ...e, selected: selectedEdges.has(e.id),
    style: selectedEdges.has(e.id) ? { stroke: "var(--mk-status-error)", strokeWidth: 3 } : e.style,
  })), [projection.edges, selectedEdges]);

  // 受控节点逐个测量；在最后一个节点可见前适配会只居中首节点。
  const measured = nodes.every((node) => node.measured?.width && node.measured.height);
  const count = nodes.length;
  const first = nodes[0]?.id;
  const second = nodes[1]?.id;
  useEffect(() => {
    if (!viewportInitialized || !measured) return;
    const added = count > previousSize.current;
    previousSize.current = count;
    if (!count || (!focus && !added)) return;
    const targets = focus ? [{ id: focus.id }] : kind === "host" ? [{ id: first }, { id: second }] : undefined;
    if (targets && kind === "host") targets.push({ id: "sources" });
    if (targets && kind === "direct") targets.push({ id: targets[0].id.replace("source", "target") });
    void fitView({ nodes: targets, maxZoom: 1.15 });
  }, [viewportInitialized, measured, count, first, second, fitView, focus, kind]);

  const onNodesChange: OnNodesChange<CanvasNode> = (changes) => {
    const result = applyFlowNodeChangeset({
      flowId, changes, rfNodes: nodes, currentRuntime: runtime, currentSelectedId: selected,
    });
    if (result.runtimeChanged) setRuntime(result.nextRuntime);
    if (result.selectionChanged) onSelect(result.nextSelectedId);
    if (!result.shouldMutateGraph) return;
    if (kind === "business") model.moveOrRemove(result.removedIds, result.committedPositions);
    else setPositions((prev) => ({ ...prev, ...result.committedPositions }));
  };

  function connect(target: string, input: string, source: string | null, output: string | null) {
    if (kind === "business") {
      model.connect(`${target}.${input}`, source && output ? `${source}.${output}` : null);
    } else if (kind === "host") {
      const data = projection.nodes.find((n) => n.id === target)?.data;
      const slot = data?.slot;
      const index = data?.inputs.findIndex((p) => p.id === input);
      if (!slot || index == null || index < 0) return;
      const value = source ? projection.nodes.find((n) => n.id === source)?.data.outputs.find((p) => p.id === output)?.source : null;
      if (value === undefined) return;
      try {
        const ref = hostRef(model.profile, slot) ?? newReference(slot);
        const arg = ref.call?.args[index];
        if (value !== null && arg && !hostSources(model.profile, slot, arg).some((option) => option.value === value)) {
          throw new Error(`${slot}.${arg.name} 无法使用此来源，请检查类型和语言。`);
        }
        if (arg?.source !== (value ?? undefined)) update((profile) => setHostSource(profile, slot, index, value));
      } catch (error) {
        reportBindingError(error);
      }
    }
  }

  function disconnect(e: Edge) {
    if (e.targetHandle) connect(e.target, e.targetHandle, null, null);
  }
  const onEdgesChange: OnEdgesChange<Edge> = (changes) => {
    const result = applyFlowEdgeChangeset({ changes, rfEdges: edges, currentSelectedEdgeIds: selectedEdges });
    if (result.selectionChanged) selectEdges(result.nextSelectedEdgeIds);
    if (!result.shouldMutateGraph) return;
    const remaining = new Set(result.nextRfEdges.map((e) => e.id));
    for (const e of edges) if (!remaining.has(e.id)) disconnect(e);
  };
  const onConnect = (conn: Connection) => {
    if (conn.targetHandle && conn.sourceHandle) connect(conn.target, conn.targetHandle, conn.source, conn.sourceHandle);
  };
  function selectNode(id: string | null) {
    onSelect(id);
    selectEdges(new Set());
  }
  function selectEdge(edge: Edge) {
    onSelect(kind === "business" ? null : edge.target);
    selectEdges(new Set([edge.id]));
  }
  function openCode(id: string) {
    const item = model.byId.get(id);
    if (item?.node.kind !== "code_fn") return;
    const path = String(item.node.params.file ?? "");
    onOpenCodeFile(path ? { group: "code", path, line: item.code?.startLine } : undefined);
  }
  return <div className="relative min-h-0 min-w-0 flex-1 bg-[var(--mk-bg-canvas)]">
    <ReactFlow<CanvasNode, Edge>
      className={theme} nodes={nodes} edges={edges} nodeTypes={NODE_TYPES}
      deleteKeyCode={["Backspace", "Delete"]} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
      onConnect={onConnect} onNodeClick={(_, node) => selectNode(node.id)}
      onNodeDoubleClick={(_, node) => { if (kind === "business") openCode(node.id); }}
      onEdgeClick={(_, e) => selectEdge(e)} onPaneClick={() => selectNode(null)}
      onPaneContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY, items: [{
          id: "fit", label: "适应画布视口", icon: <Maximize2 size={14} />, onSelect: () => void fitView(),
        }] });
      }}
      onEdgeContextMenu={(e, edge) => {
        e.preventDefault();
        if (kind === "direct") return;
        selectEdge(edge);
        setMenu({ x: e.clientX, y: e.clientY, items: [{
          id: "disconnect", label: "断开来源", danger: true, shortcut: "Del", icon: <Trash2 size={14} />,
          onSelect: () => { disconnect(edge); selectEdges(new Set()); },
        }] });
      }}
      onNodeContextMenu={(e, node) => {
        e.preventDefault();
        selectNode(node.id);
        if (kind !== "business") return;
        const item = model.byId.get(node.id);
        if (!item) return;
        const original = item.node;
        const items: ContextMenuState["items"] = [];
        if (original.kind === "code_fn") items.push({ id: "code", label: "定位到纯代码", icon: <Code2 size={14} />, onSelect: () => openCode(node.id) });
        if (original.kind !== "api_entry") items.push({
          id: "duplicate", label: "复制节点", icon: <Copy size={14} />,
          onSelect: () => selectNode(model.add({ kind: original.kind, label: original.label, ref: original.ref,
            params: original.params, position: [node.position.x + 40, node.position.y + 40] })),
        });
        items.push({ id: "delete", label: "删除节点", icon: <Trash2 size={14} />, danger: true, shortcut: "Del",
          onSelect: () => { model.moveOrRemove([node.id]); selectNode(null); } });
        setMenu({ x: e.clientX, y: e.clientY, items });
      }}
      minZoom={0.15}>
      <Background gap={18} size={1.4} color="var(--mk-dot-grid)" />
      <MiniMap zoomable pannable nodeColor="var(--mk-accent-primary)"
        maskColor={theme === "dark" ? "rgba(13, 17, 23, 0.65)" : "rgba(241, 245, 249, 0.72)"}
        style={{ backgroundColor: "var(--mk-bg-panel)", border: "1px solid var(--mk-border-subtle)", borderRadius: 8, width: 130, height: 90 }} />
      <Controls />
    </ReactFlow>
    {nodes.length === 0 && <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-xs text-[var(--mk-text-secondary)]">
      <strong className="text-sm text-[var(--mk-text-primary)]">还没有业务节点</strong>
      <p>{model.profile.mode === "api" ? "添加公开入口，再把参数接到函数或图元字段。" : "声明已有值或函数，再选择要更新的图元字段。"}</p>
      <Button className="pointer-events-auto" size="sm" onClick={() => onOpenCodeFile()}><Code2 size={14} />去纯代码编辑</Button>
    </div>}
    <ContextMenu state={menu} onClose={() => setMenu(null)} />
  </div>;
}

export function FlowTab({ focusNode, onOpenCodeFile }: FlowTabProps) {
  const model = useBusinessGraph();
  const { profile, id } = model;
  const api = profile.mode === "api";
  const direct = api ? profile.api : profile.bind;
  const [tab, setTab] = useState<CanvasKind>("business");
  const kind = tab === "direct" && !direct.length ? "business" : tab;
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; nonce: number }>();
  const handled = useRef<number | undefined>(undefined);
  const projection = useMemo(() => {
    if (kind === "direct") return directCanvas(profile);
    if (kind === "host") return api ? { nodes: [], edges: [] } : hostCanvas(profile);
    return businessCanvas(model);
  }, [kind, model, api, profile]);
  const chosen = projection.nodes.find((node) => node.id === selected);
  const slot = chosen?.data.slot ?? (kind === "host" && !api ? hostSlots(profile)[0] : undefined);
  const selectAndFocus = (nodeId: string | null) => {
    setSelected(nodeId);
    setFocus((prev) => nodeId ? { id: nodeId, nonce: (prev?.nonce ?? 0) + 1 } : undefined);
  };
  // 仅在真正换图时清除定位，不能在挂载或 StrictMode 重放时覆盖导出页的跳转。
  const previousGraph = useRef({ id, kind });
  useEffect(() => {
    if (previousGraph.current.id === id && previousGraph.current.kind === kind) return;
    previousGraph.current = { id, kind };
    setSelected(null);
    setFocus(undefined);
  }, [id, kind]);
  useEffect(() => {
    if (!focusNode || focusNode.nonce === handled.current || !model.byId.has(focusNode.id)) return;
    if (kind !== "business") { setTab("business"); return; }
    handled.current = focusNode.nonce;
    setSelected(focusNode.id);
    setFocus(focusNode);
  }, [focusNode, kind, model.byId]);
  const tabs: { id: CanvasKind; label: string }[] = [
    { id: "business", label: "业务图" }, { id: "host", label: api ? "回调签名" : "发送与运行时" },
  ];
  if (direct.length) tabs.push({ id: "direct", label: `直接绑定 (${direct.length})` });
  return <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--mk-bg-panel)]">
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--mk-border-subtle)] px-3 py-2">
      {tabs.map((t) => <Button key={t.id} size="sm" variant={kind === t.id ? "secondary" : "ghost"} aria-pressed={kind === t.id}
        className={kind === t.id ? "text-[var(--mk-accent-primary)]" : undefined} onClick={() => setTab(t.id)}>{t.label}</Button>)}
      <span className="ml-auto text-[11px] text-[var(--mk-text-muted)]">
        {kind === "business" ? "拖动输出端连接输入端，或在参数表中选择来源。选中连线后按 Delete 断开。" : kind === "direct" ? "固定连线，修改参数表即可更新。" : api ? "业务通过回调表提供实例。" : "选择调用槽位，按宿主签名接线。"}
      </span>
    </div>
    {kind === "host" && api ? <div className="min-h-0 flex-1 overflow-auto p-4"><HostBindings /></div> :
      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        <ReactFlowProvider key={`${kind}:${id}`}>
          <Canvas model={model} kind={kind} projection={projection} selected={selected} onSelect={setSelected} focus={focus} onOpenCodeFile={onOpenCodeFile} />
        </ReactFlowProvider>
        <aside className="h-[48%] min-h-0 min-w-0 shrink-0 overflow-y-auto border-l border-t border-[var(--mk-border-subtle)] p-3 md:h-full md:w-[clamp(370px,35vw,520px)] md:border-t-0">
          {kind === "business" ? <BusinessRows model={model} onOpenCodeFile={onOpenCodeFile} selected={selected} onSelect={selectAndFocus} /> :
            kind === "direct" ? <DirectBindings model={model} selected={chosen?.data.directIndex} onSelect={(i) => selectAndFocus(`source${i}`)} /> :
              <div className="space-y-3 text-xs text-[var(--mk-text-secondary)]">
                <label>调用槽位<SimpleSelect value={slot ?? ""} options={hostSlots(profile).map((s) => ({ value: s, label: s }))} onValueChange={selectAndFocus} /></label>
                <HostBindings key={slot} slot={slot} />
                <Button size="sm" onClick={() => onOpenCodeFile()}><Code2 size={13} />去纯代码编辑</Button>
              </div>}
        </aside>
      </div>}
  </div>;
}
