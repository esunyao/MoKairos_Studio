import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Controls";
import { Dialog, DialogContent } from "@/components/ui/Dialog";
import { Badge, Input } from "@/components/ui/Primitives";
import { cn } from "@/components/ui/cn";
import type { ApiEndpoint, BindRule, DynamicTargetOption } from "@/domain/codegen/types";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { ValueTypeSelect } from "./BusinessSymbols";
import { SymbolRefEditor } from "./SymbolRefEditor";
import { cType, targetKey, type BusinessGraph } from "./useBusinessGraph";

export function TargetPicker({ targets, selected, invalid, onPick }: {
  targets: DynamicTargetOption[];
  selected?: DynamicTargetOption;
  invalid?: string;
  onPick: (target: DynamicTargetOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const query = search.toLowerCase().trim();
  const filtered = open ? targets.filter((t) => `${t.label} ${t.target} ${t.frameId} ${t.graphicId}`.toLowerCase().includes(query)) : [];
  return (
    <div className="min-w-0 space-y-1">
      <span>画面 / 图元 / 字段</span>
      <Button className="h-auto min-h-7 w-full justify-between py-1 text-left" size="sm" onClick={() => { setSearch(""); setOpen(true); }}>
        <span className={cn("break-all", !selected && "text-[var(--mk-status-error)]")}>
          {selected?.label ?? (invalid ? `${invalid} 不存在或不唯一，请重选` : "选择图元字段")}
        </span>
        <ChevronDown size={13} className="shrink-0" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="选择图元字段" description="仅列出导出范围内的目标。">
          <Input aria-label="搜索图元字段" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索画面、图元、字段或 ID" />
          <div className="mt-2 max-h-[55vh] space-y-0.5 overflow-y-auto text-xs">
            {filtered.map((item) => <button type="button" key={targetKey(item)}
              className={cn("flex w-full items-center justify-between gap-2 rounded-[var(--mk-radius-sm)] p-2 text-left hover:bg-[var(--mk-bg-surface-hover)]",
                selected === item && "bg-[var(--mk-accent-primary-tint)] text-[var(--mk-accent-primary)]")}
              onClick={() => { onPick(item); setOpen(false); }}>
              <span className="min-w-0 break-all">{item.label}
                <span className="mt-0.5 block font-mono text-[10px] text-[var(--mk-text-muted)]">{item.frameId} / {item.graphicId}</span>
              </span>
              <Badge>{item.valueType}</Badge>
            </button>)}
            {!filtered.length && <p className="p-2 text-[var(--mk-text-secondary)]">没有可选字段。请检查搜索内容、导出范围或图元名称是否唯一。</p>}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function directSignature(prefix: string, api: ApiEndpoint) {
  const args = api.type === "text" ? "const char* utf8, size_t len" : `${cType(prefix, api.type)} value`;
  return `int ${prefix}_${api.name}(${args})`;
}

/** Direct entries store a key.field, not a pair of persistent IDs. Never silently choose a duplicate. */
export function DirectBindings({ model, selected, onSelect }: {
  model: BusinessGraph;
  selected?: number;
  onSelect?: (index: number) => void;
}) {
  const { profile, targets } = model;
  const update = useCodegenStore((s) => s.updateProfile);
  const uniqueTargets = useMemo(() => {
    const unique = new Map<string, DynamicTargetOption | null>();
    for (const item of targets) unique.set(item.target, unique.has(item.target) ? null : item);
    return targets.filter((t) => unique.get(t.target) === t);
  }, [targets]);
  const rows = profile.mode === "api" ? profile.api : profile.bind;
  const active = useRef<HTMLDivElement>(null);
  useEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  if (!rows.length) return null;
  const patchApi = (index: number, patch: Partial<ApiEndpoint>) => update((p) => ({
    ...p, api: p.api.map((entry, i) => i === index ? { ...entry, ...patch } : entry),
  }));
  const patchBind = (index: number, patch: Partial<BindRule>) => update((p) => ({
    ...p, bind: p.bind.map((entry, i) => i === index ? { ...entry, ...patch } : entry),
  }));
  return <section className="space-y-2 text-xs text-[var(--mk-text-secondary)]">
    <strong className="text-[var(--mk-text-primary)]">直接绑定</strong>
    <p>每个来源只对应一个目标。新映射请在业务图中添加。</p>
    {rows.map((entry, index) => <div key={index}
      ref={selected === index ? active : undefined}
      className={cn("space-y-2 border-l-2 py-1 pl-2", selected === index ? "border-[var(--mk-accent-primary)]" : "border-[var(--mk-border-subtle)]")}>
      <div className="flex items-center justify-between gap-1">
        <button type="button" disabled={!onSelect} className="min-w-0 break-all text-left font-mono enabled:hover:text-[var(--mk-accent-primary)]" onClick={() => onSelect?.(index)}>
          {"source" in entry ? `读取 → ${entry.target}` : directSignature(profile.prefix, entry)}
        </button>
        <Button variant="ghost" size="icon" title="删除直接绑定" aria-label="删除直接绑定" className="shrink-0" onClick={() => update((p) => "source" in entry
          ? { ...p, bind: p.bind.filter((_, i) => i !== index) }
          : { ...p, api: p.api.filter((_, i) => i !== index) })}><Trash2 size={13} /></Button>
      </div>
      {"source" in entry ? <>
        <SymbolRefEditor mode="direct" value={entry.source} onChange={(source) => patchBind(index, { source })} />
        <div className="flex items-end gap-3">
          <label className="min-w-0 flex-1">周期（ms）<Input type="number" min={0} step={1} value={entry.period_ms ?? ""}
            max={4294967295} onChange={(e) => {
              if (e.target.validity.valid) patchBind(index, { period_ms: e.target.value === "" ? undefined : Number(e.target.value) });
            }} /></label>
          <label className="flex items-center gap-1 pb-1"><Switch checked={entry.on_change ?? true} onCheckedChange={(on_change) => patchBind(index, { on_change })} />仅变化时</label>
        </div>
      </> : <div className="grid grid-cols-3 gap-2">
        <label>入口名<Input value={entry.name} onChange={(e) => patchApi(index, { name: e.target.value })} /></label>
        <label>参数类型<ValueTypeSelect value={entry.type} onChange={(type) => patchApi(index, { type })} /></label>
        <label>分组<Input value={entry.group} onChange={(e) => patchApi(index, { group: e.target.value })} /></label>
      </div>}
      <TargetPicker targets={uniqueTargets} selected={uniqueTargets.find((t) => t.target === entry.target)} invalid={entry.target}
        onPick={({ target }) => "source" in entry ? patchBind(index, { target }) : patchApi(index, { target })} />
    </div>)}
  </section>;
}
