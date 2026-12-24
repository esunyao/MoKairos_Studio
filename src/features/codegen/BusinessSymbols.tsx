import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SimpleSelect } from "@/components/ui/Controls";
import { Dialog, DialogContent } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Primitives";
import { toast } from "@/components/ui/toast";
import { deleteProfileSymbol, updateProfileSymbol } from "@/domain/codegen/profileSerializer";
import type { FlowValueType, SymbolDecl } from "@/domain/codegen/types";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { EditableName } from "./EditableName";
import { SymbolRefEditor } from "./SymbolRefEditor";
import { reportBindingError, symbolText, VALUE_TYPES } from "./useBusinessGraph";

export function ValueTypeSelect({ value, onChange }: {
  value?: FlowValueType;
  onChange: (type: FlowValueType) => void;
}) {
  return <SimpleSelect value={value ?? ""} options={VALUE_TYPES.map((type) => ({ label: type, value: type }))}
    onValueChange={(type) => onChange(type as FlowValueType)} placeholder="选择类型" />;
}

type NewSymbol = Omit<SymbolDecl, "type"> & { type?: FlowValueType };

export function BusinessSymbols({ onInsert }: { onInsert: (symbol: SymbolDecl) => void }) {
  const symbols = useCodegenStore((s) => s.profile.symbols);
  const update = useCodegenStore((s) => s.updateProfile);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<NewSymbol | null>(null);
  const [deleting, setDeleting] = useState(false);
  const current = symbols.find((s) => s.id === editing);
  const value = current ?? draft;
  function close() {
    setEditing(null);
    setDraft(null);
    setDeleting(false);
  }
  function change(patch: Partial<SymbolDecl>, renames?: Record<string, string>) {
    if (!current) {
      setDraft((previous) => previous && { ...previous, ...patch });
      return;
    }
    const next = { ...current, ...patch };
    try {
      update((profile) => updateProfileSymbol(profile, next, current.id, renames));
      setEditing(next.id);
    } catch (error) {
      reportBindingError(error);
    }
  }
  function create(insert: boolean) {
    if (!draft?.type) return;
    const next = { ...draft, type: draft.type, id: draft.id.trim() };
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(next.id) || symbols.some((s) => s.id === next.id)) {
      toast.error("声明 ID 须为未使用的 C 标识符");
      return;
    }
    try {
      update((profile) => updateProfileSymbol(profile, next));
      close();
      if (insert) onInsert(next);
    } catch (error) {
      reportBindingError(error);
    }
  }
  return (
    <section className="space-y-1 border-b border-[var(--mk-border-subtle)] pb-2">
      <div className="flex items-center justify-between gap-2">
        <strong>已有对象与函数</strong>
        <Button size="xs" onClick={() => setDraft({ id: "", label: "", ref: { lang: "c" } })}><Plus size={12} />声明值或函数</Button>
      </div>
      {symbols.length === 0 && <p className="text-[var(--mk-text-muted)]">先声明读取方式，再在业务图中使用。声明可跨图复用。</p>}
      {symbols.map((symbol) => (
        <div key={symbol.id} className="flex items-center gap-1">
          <button type="button" className="min-w-0 flex-1 truncate text-left font-mono hover:text-[var(--mk-accent-primary)]" onClick={() => setEditing(symbol.id)}
            title={`编辑 ${symbol.id} · ${symbolText(symbol.ref)}`}>
            {symbol.label || symbol.id} · {symbolText(symbol.ref) || "未填写读取方式"}{symbol.ref.call && "(…)"} : {symbol.type}
          </button>
          <Button size="xs" variant="ghost" onClick={() => setEditing(symbol.id)}>编辑</Button>
          <Button size="xs" onClick={() => onInsert(symbol)}>{symbol.ref.call ? "添加调用" : "添加值"}</Button>
        </div>
      ))}
      <Dialog open={!!value} onOpenChange={(open) => { if (!open) close(); }}>
        {value && <DialogContent title={current ? `编辑声明 ${current.id}` : "声明已有值或函数"}
          description={current ? "修改立即应用到所有引用。更改类型会断开变型端口。" : "声明只描述已有接口。业务图中的每个调用节点独立接收实参。"}
          className="w-[min(94vw,760px)]">
          <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <label>声明 ID{current ? <EditableName label="声明 ID" value={value.id} onCommit={(id) => change({ id })} /> :
                <Input value={value.id} onChange={(e) => change({ id: e.target.value })} />}</label>
              <label>显示名<Input value={value.label} onChange={(e) => change({ label: e.target.value })} /></label>
              <label>{value.ref.call ? "返回类型" : "值类型"}<ValueTypeSelect value={value.type} onChange={(type) => change({ type })} /></label>
            </div>
            <SymbolRefEditor mode="business" value={value.ref} onChange={(ref, renames) => change({ ref }, renames)} />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-xs">
            {current ? deleting ? <>
              <span className="mr-auto">将断开引用该声明的连线，保留节点供重新选择。</span>
              <Button size="sm" onClick={() => setDeleting(false)}>取消</Button>
              <Button size="sm" variant="danger" onClick={() => {
                update((p) => deleteProfileSymbol(p, current.id));
                close();
              }}>确认删除声明</Button>
            </> : <>
              <Button size="sm" variant="ghost" className="mr-auto" onClick={() => setDeleting(true)}><Trash2 size={13} />删除声明</Button>
              <Button size="sm" variant="primary" onClick={close}>完成</Button>
            </> : <>
              <Button size="sm" variant="ghost" onClick={close}>取消</Button>
              <Button size="sm" disabled={!value.type} onClick={() => create(false)}>仅保存声明</Button>
              <Button size="sm" variant="primary" disabled={!value.type} onClick={() => create(true)}>保存并加入当前图</Button>
            </>}
          </div>
        </DialogContent>}
      </Dialog>
    </section>
  );
}
