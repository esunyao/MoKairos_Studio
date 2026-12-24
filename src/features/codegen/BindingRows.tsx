import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Code2, Plus, Trash2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SimpleSelect } from "@/components/ui/Controls";
import { Dialog, DialogContent } from "@/components/ui/Dialog";
import { Badge, Input } from "@/components/ui/Primitives";
import { cn } from "@/components/ui/cn";
import { toast } from "@/components/ui/toast";
import { isPortTypeCompatible } from "@/domain/codegen/nodeRegistry";
import type { FlowNode, FlowValueType } from "@/domain/codegen/types";
import { RM_PROTOCOL_COLORS } from "@/domain/protocol/constants";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { BusinessSymbols, ValueTypeSelect } from "./BusinessSymbols";
import { DirectBindings, TargetPicker } from "./DirectBindings";
import { EditableName } from "./EditableName";
import {
  KIND_NAMES, cType, entryArgs, symbolText, useBusinessGraph,
  type BusinessGraph, type BusinessNode, type EntryArg, type OpenCodeFile,
} from "./useBusinessGraph";

interface RowsProps {
  model: BusinessGraph;
  onOpenCodeFile: OpenCodeFile;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
}

function FlowPicker({ model }: { model: BusinessGraph }) {
  const select = useCodegenStore((s) => s.setActiveFlowId);
  const create = useCodegenStore((s) => s.ensureFlowExists);
  const remove = useCodegenStore((s) => s.deleteFlowGraph);
  const [action, setAction] = useState<"create" | "remove" | null>(null);
  const [name, setName] = useState("");
  const ids = model.flowIds.length ? model.flowIds : [model.id];
  function submit() {
    if (action === "create") {
      const id = name.trim();
      if (!id || /[.\p{Cc}]/u.test(id) || id in model.profile.flows) {
        toast.error("业务图 ID 不能为空、重复或含点号、控制字符");
        return;
      }
      create(id);
    } else remove(model.id);
    setAction(null);
  }
  return <div className="flex items-center gap-1">
    <label className="flex min-w-0 flex-1 items-center gap-2"><strong className="shrink-0">业务图</strong>
      <SimpleSelect className="min-w-0" value={model.id} options={ids.map((id) => ({ value: id, label: id }))} onValueChange={select} />
    </label>
    <Button size="sm" onClick={() => { setName(""); setAction("create"); }}><Plus size={13} />新建图</Button>
    {ids.length > 1 && <Button size="icon" variant="ghost" aria-label="删除当前业务图" title="删除当前业务图" onClick={() => setAction("remove")}><Trash2 size={14} /></Button>}
    <Dialog open={action !== null} onOpenChange={(open) => { if (!open) setAction(null); }}>
      <DialogContent title={action === "create" ? "新建业务图" : `删除业务图 ${model.id}？`}
        description={action === "create" ? "每张公开 API 图只声明一个入口。图 ID 不参与生成函数名。" : "将同时删除本图中的节点与连线，不影响手写源码和其他业务图。"}>
        {action === "create" && <label className="block text-xs">业务图 ID<Input value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) submit(); }} /></label>}
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" onClick={() => setAction(null)}>取消</Button>
          <Button size="sm" variant={action === "create" ? "primary" : "danger"} onClick={submit}>{action === "create" ? "创建" : "删除业务图"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}

function EntryEditor({ model, node }: { model: BusinessGraph; node: FlowNode }) {
  const args = entryArgs(node);
  const [name, setName] = useState("");
  const [type, setType] = useState<FlowValueType>();
  const { prefix } = model.profile;
  const update = (patch: Record<string, unknown>, renames?: Record<string, string>) =>
    model.change({ ...node, params: { ...node.params, ...patch } }, renames);
  function setArg(i: number, arg: EntryArg) {
    const old = args[i]?.name;
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(arg.name) || args.some((other, j) => j !== i && other.name === arg.name)) {
      toast.error("参数名须为不重复的 C 标识符");
      return;
    }
    const next = args.slice();
    next[i] = arg;
    update({ args: next }, old && old !== arg.name ? { [old]: arg.name } : undefined);
    if (i === args.length) {
      setName("");
      setType(undefined);
    }
  }
  function move(i: number, j: number) {
    const next = args.slice();
    [next[i], next[j]] = [next[j], next[i]];
    update({ args: next });
  }
  return <div className="space-y-2">
    <div className="grid grid-cols-2 gap-2">
      <label>入口名（不含前缀）<Input className="font-mono" value={String(node.params.name ?? "")} onChange={(e) => update({ name: e.target.value })} /></label>
      <label>分组（可选）<Input value={String(node.params.group ?? "")} onChange={(e) => update({ group: e.target.value })} /></label>
    </div>
    {!!node.params.name && <code className="block break-all text-[var(--mk-accent-primary)]">int {prefix}_{String(node.params.name)}({args.map((arg) => `${cType(prefix, arg.type)} ${arg.name}`).join(", ") || "void"})</code>}
    <div className="grid grid-cols-[1fr_6rem_5.5rem] gap-1 text-[11px] text-[var(--mk-text-muted)]"><span>参数名</span><span>类型</span><span>调用顺序</span></div>
    {args.map((arg, i) => {
      const dest = model.destinations.get(`${node.id}.${arg.name}`);
      return <div key={i} className="space-y-1">
        <div className="grid grid-cols-[minmax(0,1fr)_6rem_5.5rem] items-center gap-1">
          <EditableName value={arg.name} label="参数名" onCommit={(next) => setArg(i, { ...arg, name: next })} />
          <ValueTypeSelect value={arg.type} onChange={(next) => setArg(i, { ...arg, type: next })} />
          <div className="flex justify-end">
            <Button size="icon" variant="ghost" aria-label={`上移 ${arg.name}`} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={13} /></Button>
            <Button size="icon" variant="ghost" aria-label={`下移 ${arg.name}`} disabled={i === args.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={13} /></Button>
            <Button size="icon" variant="ghost" aria-label={`删除 ${arg.name}`} onClick={() => update({ args: args.filter((_, j) => j !== i) })}><Trash2 size={13} /></Button>
          </div>
        </div>
        <p className="break-all text-[11px] text-[var(--mk-text-muted)]">业务调用者传入 → {dest?.map((to) => {
          const [id, port] = to.split(".");
          const target = model.byId.get(id);
          return target ? `${target.title}.${port} (${id})` : to;
        }).join("、") ?? "未使用"}</p>
      </div>;
    })}
    <div className="grid grid-cols-[minmax(0,1fr)_6rem_5.5rem] gap-1">
      <Input value={name} aria-label="新参数名" placeholder="新参数名" className="font-mono" onChange={(e) => setName(e.target.value)} />
      <ValueTypeSelect value={type} onChange={setType} />
      <Button size="sm" disabled={!type || !name.trim()} onClick={() => { if (type) setArg(args.length, { name: name.trim(), type }); }}><Plus size={12} />添加参数</Button>
    </div>
  </div>;
}

const COLORS = RM_PROTOCOL_COLORS.map(({ id, label }) => ({ value: String(id), label: `${id} · ${label}` }));

function ConstantEditor({ model, node }: { model: BusinessGraph; node: FlowNode }) {
  const type = node.params.type as FlowValueType | undefined;
  const value = node.params.value;
  const [draft, setDraft] = useState<string | null>(null);
  const setValue = (next: number | string | boolean | undefined) => model.change({ ...node, params: next === undefined ? { type } : { type, value: next } });
  const color = RM_PROTOCOL_COLORS.find((c) => c.enumName === value || (c.id === 0 && value === "team"));
  return <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
    <label>类型<ValueTypeSelect value={type} onChange={(next) => {
      setDraft(null);
      model.change({ ...node, params: { type: next } });
    }} /></label>
    {type && <label>常量值{type === "bool" ? <SimpleSelect value={String(value ?? "")} options={[{ value: "true", label: "true" }, { value: "false", label: "false" }]}
      onValueChange={(v) => setValue(v === "true")} /> : type === "color" ? <SimpleSelect value={String(color?.id ?? value ?? "")} options={COLORS} onValueChange={(v) => setValue(Number(v))} /> :
      <Input value={draft ?? String(value ?? "")} onBlur={() => setDraft(null)} onChange={(e) => {
        const raw = e.target.value;
        if (type === "text") setValue(raw);
        else {
          setDraft(raw);
          const valid = type === "int32" ? /^[+-]?\d+$/.test(raw) : /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw);
          setValue(valid && Number.isFinite(Number(raw)) ? Number(raw) : undefined);
        }
      }} />}</label>}
  </div>;
}

function InputRows({ model, item }: { model: BusinessGraph; item: BusinessNode }) {
  if (!item.inputs.length) return null;
  return <div className="grid grid-cols-[minmax(3rem,0.75fr)_3rem_minmax(5rem,1.5fr)_3.8rem] items-center gap-x-1 gap-y-1.5 text-[11px]">
    <span>参数名</span><span>类型</span><span>来源</span><span>绑定状态</span>
    {item.inputs.map((input, i) => {
      const to = `${item.node.id}.${input.id}`;
      const from = model.incoming.get(to);
      const options = model.sources.filter((s) => s.nodeId !== item.node.id && isPortTypeCompatible(s.type, input.type));
      const selected = options.find((o) => o.value === from);
      return <div className="contents" key={`${input.id}:${i}`}>
        <span className="break-all font-mono">{item.node.kind === "graphic_sink" ? String(item.node.params.field) : input.id}</span>
        <span className="font-mono">{input.type}</span>
        <div title={selected?.label ?? from} className="min-w-0">
          {options.length > 0 ? <SimpleSelect className={cn("px-1.5", !selected && "border-[var(--mk-status-error)]")} value={selected?.value ?? ""}
            placeholder={from ? "来源失效" : "选择来源"} options={options} onValueChange={(source) => model.connect(to, source)} /> :
            <span className="text-[var(--mk-status-error)]">请添加匹配的值</span>}
        </div>
        <div className="flex items-center justify-between">
          <span className={selected ? "text-[var(--mk-status-ok)]" : "text-[var(--mk-status-error)]"}>{selected ? "已接" : "缺参"}</span>
          {from && <Button variant="ghost" size="icon" title="断开来源" aria-label={`断开 ${input.id} 的来源`} onClick={() => model.connect(to, null)}><Unplug size={13} /></Button>}
        </div>
      </div>;
    })}
  </div>;
}

function CodeFunctionPicker({ model, item, onOpenCodeFile }: { model: BusinessGraph; item: BusinessNode; onOpenCodeFile: OpenCodeFile }) {
  const { node, code } = item;
  const choices = model.codeChoices;
  const file = String(node.params.file ?? "");
  return <div className="space-y-1">
    <div className="flex items-end gap-1">
      <label className="min-w-0 flex-1">函数与源文件
        {choices.length ? <SimpleSelect options={choices} value={code?.wireable ? JSON.stringify([file, node.ref]) : ""} placeholder="选择可调用的 C 函数"
          onValueChange={(choice) => {
            const value = choices.find((c) => c.value === choice);
            if (value) model.change({ ...node, ref: value.name, params: { file: value.path } });
          }} /> : <span className="block">未找到可调用的 .c 函数</span>}
      </label>
      <Button size="sm" onClick={() => onOpenCodeFile(file ? { group: "code", path: file, line: code?.startLine } : undefined)}><Code2 size={13} />去纯代码编辑</Button>
    </div>
    {code && <code className="block break-all text-[11px]">{code.returnType} {code.name}({code.params.map((p) => `${p.cType} ${p.name}`).join(", ") || "void"})</code>}
    {node.ref && !code?.wireable && <p className="break-all text-[var(--mk-status-error)]">{file} / {node.ref}：{code?.unsupportedReason || "函数失效，请重选"}</p>}
  </div>;
}

function NodeFields({ model, item, onOpenCodeFile }: { model: BusinessGraph; item: BusinessNode; onOpenCodeFile: OpenCodeFile }) {
  const { node } = item;
  switch (node.kind) {
    case "api_entry": return <EntryEditor model={model} node={node} />;
    case "const": return <ConstantEditor model={model} node={node} />;
    case "code_fn": return <CodeFunctionPicker model={model} item={item} onOpenCodeFile={onOpenCodeFile} />;
    case "session_state": return <label>会话状态<SimpleSelect value={node.ref ?? ""} options={[
      { value: "robot_id", label: "robot_id · int32" }, { value: "is_ready", label: "is_ready · bool" },
    ]} onValueChange={(ref) => model.change({ ...node, ref })} /></label>;
    case "graphic_sink": return <TargetPicker targets={model.targets} invalid={node.ref} selected={item.target}
      onPick={({ target, frameId, graphicId, field }) => model.change({ ...node, ref: target, params: { frameId, graphicId, field } })} />;
    case "external_fn":
    case "symbol_source": {
      const fn = node.kind === "external_fn";
      const options = model.profile.symbols.filter((s) => !!s.ref.call === fn).map((s) => ({
        value: `symbol:${s.id}`, label: `${s.id} · ${symbolText(s.ref)} → ${s.type}`,
      }));
      const valid = options.some((s) => s.value === node.ref);
      return <label>业务声明
        {options.length > 0 && <SimpleSelect value={valid ? node.ref! : ""} options={options} onValueChange={(ref) => model.change({ ...node, ref })} />}
        {!valid && <span className="block break-all text-[var(--mk-status-error)]">{node.ref} 失效，请重选或声明{fn ? "函数" : "值"}。</span>}
      </label>;
    }
  }
}

function NodeRow({ model, item, onOpenCodeFile, selected, onSelect }: RowsProps & { item: BusinessNode }) {
  const { node } = item;
  const row = useRef<HTMLDivElement>(null);
  const active = selected === node.id;
  useEffect(() => { if (active) row.current?.scrollIntoView({ block: "nearest" }); }, [active]);
  return <div ref={row} className={cn("scroll-mt-20 space-y-2 border-l-2 py-1 pl-2", active ? "border-[var(--mk-accent-primary)]" : "border-[var(--mk-border-subtle)]")}>
    <div className="flex items-center justify-between gap-1">
      <button type="button" className="flex min-w-0 items-center gap-2 text-left hover:text-[var(--mk-accent-primary)]" onClick={() => onSelect?.(node.id)}>
        <strong className="shrink-0">{KIND_NAMES[node.kind]}</strong><span className="truncate font-mono" title={item.title}>{item.title}</span><Badge>{node.id}</Badge>
      </button>
      <Button size="icon" variant="ghost" className="shrink-0" aria-label={`删除节点 ${node.id}`} title="删除节点与相邻连线" onClick={() => { model.moveOrRemove([node.id]); if (active) onSelect?.(null); }}><Trash2 size={14} /></Button>
    </div>
    <NodeFields model={model} item={item} onOpenCodeFile={onOpenCodeFile} />
    <InputRows model={model} item={item} />
    {item.errors?.map((err, i) => <p key={i} className="break-all text-[11px] text-[var(--mk-status-error)]">{err}</p>)}
  </div>;
}

export function BusinessRows(props: RowsProps) {
  const { model, onSelect, onOpenCodeFile } = props;
  const api = model.profile.mode === "api";
  const add = (partial: Omit<FlowNode, "id">) => {
    const id = model.add(partial);
    onSelect?.(id);
  };
  return <div className="space-y-3 text-xs text-[var(--mk-text-secondary)]">
    <FlowPicker model={model} />
    {!api && <BusinessSymbols onInsert={(symbol) => add({ kind: symbol.ref.call ? "external_fn" : "symbol_source", ref: `symbol:${symbol.id}`, params: {} })} />}
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-1.5 bg-[var(--mk-bg-panel)] py-1">
      {api && !model.nodes.some((item) => item.node.kind === "api_entry") &&
        <Button variant="primary" size="xs" onClick={() => add({ kind: "api_entry", params: { name: "", group: "", args: [] } })}><Plus size={12} />公开入口</Button>}
      {["const", "session_state", "code_fn", "graphic_sink"].map((kind) => <Button size="xs" key={kind} onClick={() => add({ kind, params: {} })}><Plus size={12} />{KIND_NAMES[kind]}</Button>)}
      <Button variant="ghost" size="xs" onClick={() => onOpenCodeFile()}><Code2 size={13} />去纯代码编辑</Button>
    </div>
    {!model.nodes.length && <p className="leading-5 text-[var(--mk-text-muted)]">{api ? "添加公开入口并列出业务参数，再为函数和图元选择来源。" : "添加已有值或函数，再为每个参数和图元字段选择来源。"}仅显示静态布局时可留空。</p>}
    {model.nodes.map((item) => <NodeRow key={`${model.id}:${item.node.id}`} {...props} item={item} />)}
    {model.staleEdges.map(({ from, to }, i) => <div key={i} className="flex items-center justify-between gap-2 text-[var(--mk-status-error)]">
      <span className="break-all">端口失效：{from} → {to}</span><Button size="xs" className="shrink-0" onClick={() => model.connect(to, null)}>断开</Button>
    </div>)}
  </div>;
}

export function BindingRows({ onOpenCodeFile }: { onOpenCodeFile: OpenCodeFile }) {
  const model = useBusinessGraph();
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => { setSelected(null); }, [model.id]);
  return <div className="space-y-4">
    <BusinessRows model={model} onOpenCodeFile={onOpenCodeFile} selected={selected} onSelect={setSelected} />
    <DirectBindings model={model} />
  </div>;
}
