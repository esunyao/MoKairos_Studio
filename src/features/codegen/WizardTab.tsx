import { useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SimpleSelect, Switch } from "@/components/ui/Controls";
import { Dialog, DialogContent } from "@/components/ui/Dialog";
import { Badge, Input } from "@/components/ui/Primitives";
import { cn } from "@/components/ui/cn";
import { toast } from "@/components/ui/toast";
import { BUILTIN_PRESETS_FALLBACK, isValidPrefix } from "@/domain/codegen/profileSerializer";
import {
  collectGraphicTargetOptions,
  type CodegenMode,
  type CodegenPresetInfo,
  type CodegenProfile,
  type TransportKind,
} from "@/domain/codegen/types";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { useDocumentStore } from "@/stores/useDocumentStore";
import { BindingRows } from "./BindingRows";
import { HostBindings, hostInvocation, hostRef } from "./HostBindings";
import { cType, entryArgs, symbolText, type OpenCodeFile } from "./useBusinessGraph";

const architectures = {
  api: ["公开 API", "业务把数据传给 UI"],
  mapping: ["映射已有库", "UI 按节拍读取已有对象"],
} as const;
const channels = {
  payload: ["已有协议库接收载荷", "协议库封帧"],
  frame: ["已有串口接收整帧", "UI 封帧"],
} as const;

function Choice<T extends string>({ value, options, onChange }: {
  value: T;
  options: Record<T, readonly [string, string]>;
  onChange: (choice: T) => void;
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-2">
      {(Object.keys(options) as T[]).map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "flex items-center justify-between gap-2 rounded-[var(--mk-radius-md)] border px-3 py-2.5 text-left cursor-pointer",
            value === key
              ? "border-[var(--mk-accent-primary)] bg-[var(--mk-accent-primary-tint)]"
              : "border-[var(--mk-border-subtle)] bg-[var(--mk-bg-surface)] hover:border-[var(--mk-border-strong)]",
          )}
        >
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <strong className="font-semibold text-[var(--mk-text-primary)]">{options[key][0]}</strong>
            <span className="text-[var(--mk-text-secondary)]">{options[key][1]}</span>
          </span>
          {value === key && <Check className="size-4 shrink-0 text-[var(--mk-accent-primary)]" />}
        </button>
      ))}
    </div>
  );
}

function transportRemovals({ transport }: CodegenProfile) {
  const items: string[] = [];
  for (const key of ["send", "write", "crc8", "crc16", "seq"] as const) {
    const ref = transport[key];
    if (ref && typeof ref !== "string") {
      items.push(`transport.${key} · ${symbolText(ref) || "未完成"}`);
    }
  }
  if (transport.send_ok) items.push(`transport.send_ok · ${transport.send_ok}`);
  return items;
}

function architectureRemovals(profile: CodegenProfile) {
  const items = [
    ...Object.entries(profile.flows)
      .filter(([id, graph]) => id !== "main" || graph.nodes.length || graph.edges.length || graph.layout)
      .map(([id, graph]) => {
        const names = graph.nodes.filter((n) => n.kind === "api_entry" && n.params.name).map((n) => n.params.name);
        return `业务图 · ${id}${names.length ? `（${names.join("、")}）` : ""}`;
      }),
    ...profile.api.map((ep) => `接口 · ${ep.name} → ${ep.target}`),
    ...profile.bind.map((b) => `直接绑定 · ${b.target}`),
    ...profile.symbols.map((s) => `符号 · ${s.id}`),
    ...profile.libraries.map((name) => `库 · ${name}`),
    ...transportRemovals(profile),
  ];
  for (const key of ["robot_id", "online", "port_ready", "now_ms", "lock", "unlock"] as const) {
    const ref = profile.runtime[key];
    if (ref) items.push(`runtime.${key} · ${symbolText(ref) || "未完成"}`);
  }
  return items;
}

type Change = { preset: CodegenPresetInfo } | { kind: TransportKind };

function CallSummary({ profile }: { profile: CodegenProfile }) {
  const { prefix, mode } = profile;
  const signatures: string[] = [];
  if (mode === "api") {
    for (const entry of profile.api) {
      const args = entry.type === "text" ? "const char* utf8, size_t len" : `${cType(prefix, entry.type)} value`;
      signatures.push(`int ${prefix}_${entry.name}(${args});`);
    }
    for (const flow of Object.values(profile.flows)) {
      for (const node of flow.nodes) {
        if (node.kind !== "api_entry" || !node.params.name) continue;
        const signature = entryArgs(node).map((a) => `${cType(prefix, a?.type) ?? "?"} ${a?.name || "?"}`).join(", ");
        signatures.push(`int ${prefix}_${node.params.name}(${signature || "void"});`);
      }
    }
  }
  const slot = profile.transport.kind === "payload" ? "send" : "write";
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 break-all text-[var(--mk-text-secondary)]">
      <code>{prefix}_init({mode === "api" ? "&port" : ""})</code>
      {mode === "api" && (signatures.length ? signatures.map((signature, i) => (
        <code key={i}>{signature}</code>
      )) : <span>入口示例：<code>{prefix}_update_battery(pct)</code></span>)}
      <code>{prefix}_poll(now_ms)</code>
      {mode === "mapping" && (
        <span>发送调用：<code>{hostRef(profile, slot) ? hostInvocation(profile, slot) : "待配置"}</code></span>
      )}
    </div>
  );
}

function EnumNames() {
  const doc = useDocumentStore((s) => s.doc);
  const { prefix, frames } = useCodegenStore((s) => s.profile);
  const header = useCodegenStore((s) => s.previewStatus === "ready" ? s.previewFiles[`include/${prefix}.h`] : undefined);
  if (!header || !isValidPrefix(prefix)) return <p>桌面版生成预览后，在此查看实际枚举名及其来源。</p>;

  // Use the assigned numeric IDs and source comments from the actual header, never re-create suffixes.
  const fields = new Map<string, string[]>();
  for (const item of collectGraphicTargetOptions(doc, frames)) {
    const id = JSON.stringify([item.frameId, item.graphicId]);
    const list = fields.get(id);
    if (list) list.push(item.field);
    else fields.set(id, [item.field]);
  }
  const graphics = doc.frames
    .filter((f) => !frames.length || frames.includes(f.id) || frames.includes(f.name))
    .flatMap((f) => f.graphics.map((g) => fields.get(JSON.stringify([f.id, g.id]))));
  const rows = [];
  const pattern = new RegExp(String.raw`^\s*(${prefix.toUpperCase()}_(FRAME|G)_\w+)\s*=\s*(\d+)\s*,\s*\/\*(.*?)\*\/`, "gm");
  for (const [, name, type, index, label] of header.matchAll(pattern)) {
    rows.push(
      <div key={name} className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-[var(--mk-border-subtle)] py-1.5">
        <span>{label.trim()}{type === "G" && <span className="ml-2 text-[var(--mk-text-muted)]">{graphics[Number(index)]?.join(", ")}</span>}</span>
        <code className="text-[var(--mk-text-primary)]">{name}</code>
      </div>,
    );
  }
  return rows.length ? <div className="max-h-64 overflow-auto break-all">{rows}</div> : <p>公开头中没有标注来源的枚举。</p>;
}

function Naming() {
  const { prefix, cpp_wrapper } = useCodegenStore((s) => s.profile);
  const updateProfile = useCodegenStore((s) => s.updateProfile);
  const [showNames, setShowNames] = useState(false);
  const valid = isValidPrefix(prefix);
  return (
    <div className="space-y-2 border-t border-[var(--mk-border-subtle)] pt-3 text-[var(--mk-text-secondary)]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2">
          生成符号前缀
          <Input
            className="w-40 font-mono"
            value={prefix}
            aria-invalid={!valid}
            onChange={(e) => updateProfile((p) => ({ ...p, prefix: e.target.value }))}
          />
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={cpp_wrapper} onCheckedChange={(checked) => updateProfile((p) => ({ ...p, cpp_wrapper: checked }))} />
          C++20 封装
        </label>
        {valid && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 break-all text-[var(--mk-text-primary)]">
            <code>include/{prefix}.h</code><code>{prefix}_init</code><code>{prefix.toUpperCase()}_H</code>
            {cpp_wrapper && <code>mokairos::{prefix}::Init</code>}
          </div>
        )}
      </div>
      {!valid && <p role="alert" className="text-[var(--mk-status-error)]">以小写字母开头，仅含小写字母、数字和下划线，最长 24 字符。不能以 ui_ 开头，不能为 ui、crc、protocol、frame 或 referee。</p>}
      <details onToggle={(e) => setShowNames(e.currentTarget.open)} className="space-y-1.5 text-[11px]">
        <summary className="cursor-pointer">画面、图元与字段对应的枚举（不改动外部对象名）</summary>
        {showNames && <EnumNames />}
      </details>
    </div>
  );
}

function Libraries() {
  const libraries = useCodegenStore((s) => s.profile.libraries);
  const updateProfile = useCodegenStore((s) => s.updateProfile);
  const [target, setTarget] = useState("");
  const name = target.trim();
  const valid = /^[A-Za-z0-9_.+-]+(?:::[A-Za-z0-9_.+-]+)*$/.test(name);
  const add = () => {
    if (!valid) return;
    if (libraries.includes(name)) toast.warn(`已关联 ${name}`);
    else updateProfile((p) => ({ ...p, libraries: [...p.libraries, name] }));
    setTarget("");
  };
  return (
    <div className="space-y-2 border-t border-[var(--mk-border-subtle)] pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex flex-wrap items-center gap-2 font-medium">
          还需要链接的 CMake 目标
          <Input
            className="w-52 font-mono" value={target} placeholder="Board::Telemetry"
            onChange={(e) => setTarget(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) add(); }}
          />
        </label>
        <Button size="sm" onClick={add} disabled={!valid}><Plus className="size-3.5" />添加</Button>
      </div>
      {name && !valid && <p role="alert" className="text-[var(--mk-status-error)]">每段仅含字母、数字、_ . + -，命名空间用 :: 分隔且不能为空。</p>}
      <p className="text-[var(--mk-text-secondary)]">固件已链接的库留空。这里只引用已有目标，不查找或复制库；声明头文件在各调用处填写。</p>
      <div className="flex flex-wrap gap-1.5">
        {libraries.map((library, i) => (
          <Button
            key={i} size="xs" aria-label={`移除 ${library}`}
            onClick={() => updateProfile((p) => ({ ...p, libraries: p.libraries.filter((_, n) => n !== i) }))}
          >
            <code>{library}</code><X className="size-3" />
          </Button>
        ))}
      </div>
    </div>
  );
}

function RuntimeOptions() {
  const doc = useDocumentStore((s) => s.doc);
  const { frames, start_frame, text_encoding, runtime, transport, custom_hooks } = useCodegenStore((s) => s.profile);
  const updateProfile = useCodegenStore((s) => s.updateProfile);
  const selected = doc.frames.filter((f) => !frames.length || frames.includes(f.id) || frames.includes(f.name));
  const start = selected.find((f) => f.id === start_frame || f.name === start_frame);
  const automatic = selected.find((f) => f.id === doc.activeFrameId) ?? selected[0];
  const capacity = transport.max_frame ?? 128;
  const interval = runtime.min_interval_ms ?? 34;
  const changeNumber = (key: "max_frame" | "min_interval_ms", value: number) => {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return;
    updateProfile((p) => key === "max_frame"
      ? { ...p, transport: { ...p.transport, max_frame: value } }
      : { ...p, runtime: { ...p.runtime, min_interval_ms: value } });
  };
  return (
    <div className="space-y-4 pt-4 text-[var(--mk-text-secondary)]">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        <label className="space-y-1">
          <span>最小发包间隔（ms）</span>
          <Input type="number" min={1} value={interval || ""} onChange={(e) => changeNumber("min_interval_ms", Number(e.target.value))} />
          {!interval && <span className="text-[var(--mk-status-error)]">至少 1 ms</span>}
        </label>
        {transport.kind === "frame" && (
          <label className="space-y-1">
            <span>整帧容量（字节，至少 120）</span>
            <Input type="number" min={120} value={capacity || ""} onChange={(e) => changeNumber("max_frame", Number(e.target.value))} />
            {capacity < 120 && <span className="text-[var(--mk-status-error)]">容量不足，无法容纳最大绘图帧</span>}
          </label>
        )}
        <label className="min-w-0 space-y-1">
          <span>文字编码</span>
          <SimpleSelect
            value={text_encoding}
            onValueChange={(v) => updateProfile((p) => ({ ...p, text_encoding: v === "utf16le" ? "utf16le" : "utf8" }))}
            options={[{ value: "utf8", label: "UTF-8" }, { value: "utf16le", label: "UTF-16LE" }]}
          />
        </label>
        <label className="min-w-0 space-y-1">
          <span>起始画面</span>
          <SimpleSelect
            value={start ? `id:${start.id}` : start_frame ? "" : "auto"}
            placeholder={`不在范围内 · ${start_frame}`}
            onValueChange={(v) => updateProfile((p) => ({ ...p, start_frame: v === "auto" ? undefined : v.slice(3) }))}
            options={[
              { value: "auto", label: automatic ? `自动 · ${automatic.name}` : "自动" },
              ...selected.map((f) => ({ value: `id:${f.id}`, label: f.name })),
            ]}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <label className="flex items-center gap-2">
          <Switch
            checked={Boolean(runtime.clear_layers_on_start)}
            onCheckedChange={(checked) => updateProfile((p) => ({ ...p, runtime: { ...p.runtime, clear_layers_on_start: checked } }))}
          />
          上线时先发 0x0100 清图层
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={custom_hooks} onCheckedChange={(checked) => updateProfile((p) => ({ ...p, custom_hooks: checked }))} />
          启用 custom/ 业务钩子
        </label>
      </div>
      <div className="space-y-2">
        <p>导出画面：不勾选表示全部。自动从范围内的活动画面开始，否则用首个画面。</p>
        <div className="flex flex-wrap gap-2">
          {doc.frames.map((f) => {
            const active = frames.includes(f.id) || frames.includes(f.name);
            return (
              <Button
                key={f.id} size="sm" aria-pressed={active} variant={active ? "primary" : "secondary"}
                onClick={() => updateProfile((p) => ({
                  ...p,
                  frames: active ? p.frames.filter((key) => key !== f.name && key !== f.id) : [...p.frames, f.id],
                }))}
              >
                {active && <Check className="size-3" />}{f.name}
              </Button>
            );
          })}
          {frames.filter((key) => !doc.frames.some((f) => key === f.id || key === f.name)).map((key) => (
            <Button key={key} size="sm" variant="danger" onClick={() => updateProfile((p) => ({ ...p, frames: p.frames.filter((name) => name !== key) }))}>
              移除失效画面 {key}<X className="size-3" />
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function WizardTab({ onOpenCodeFile }: { onOpenCodeFile: OpenCodeFile }) {
  const profile = useCodegenStore((s) => s.profile);
  const builtinPresets = useCodegenStore((s) => s.builtinPresets);
  const applyPreset = useCodegenStore((s) => s.applyPreset);
  const updateProfile = useCodegenStore((s) => s.updateProfile);
  const [pending, setPending] = useState<{ change: Change; items: string[] } | null>(null);
  const { mode, transport } = profile;

  const apply = (change: Change) => {
    if ("preset" in change) applyPreset(change.preset);
    else updateProfile((p) => ({ ...p, transport: { kind: change.kind, max_frame: p.transport.max_frame } }));
    setPending(null);
  };
  const request = (change: Change) => {
    const items = "preset" in change ? architectureRemovals(profile) : transportRemovals(profile);
    if (items.length) setPending({ change, items });
    else apply(change);
  };
  const chooseMode = (next: CodegenMode) => {
    if (next === mode) return;
    const preset = builtinPresets.find((p) => p.mode === next) ?? BUILTIN_PRESETS_FALLBACK.find((p) => p.mode === next);
    if (preset) request({ preset });
  };
  const chooseChannel = (kind: TransportKind) => {
    if (kind !== transport.kind) request({ kind });
  };

  return (
    <div className="h-full min-w-0 flex-1 overflow-y-auto p-4 pb-16 text-xs text-[var(--mk-text-primary)]">
      <div className="mx-auto max-w-[1240px] divide-y divide-[var(--mk-border-subtle)] rounded-[var(--mk-radius-md)] border border-[var(--mk-border-subtle)] bg-[var(--mk-bg-panel)]">
        <section className="space-y-3 p-4">
          <h3 className="text-sm font-semibold">1. 谁提供业务数据？</h3>
          <Choice value={mode} options={architectures} onChange={chooseMode} />
          <CallSummary profile={profile} />
          <Naming />
        </section>
        <section className="space-y-3 p-4">
          <h3 className="text-sm font-semibold">2. 谁负责封帧？</h3>
          <Choice value={transport.kind} options={channels} onChange={chooseChannel} />
          <p className="leading-relaxed text-[var(--mk-text-secondary)]">
            {transport.kind === "payload"
              ? <>UI 交付命令号 <code>0x0301</code>、含交互头的载荷 <code>data</code> 和载荷字节数 <code>len</code>。外层帧头、校验和包序均由协议库处理。</>
              : <>UI 交付以 <code>0xA5</code> 开头的整帧 <code>buf</code> 和整帧字节数 <code>len</code>，负责 CRC 和序号，串口只写字节。共享串口时须统一分配序号。</>}
            缓冲区仅在调用期间有效。
          </p>
        </section>
        <section className="min-w-0 space-y-4 p-4">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">3. 参数从哪里来？<Badge tone="accent">{architectures[mode][0]}</Badge></h3>
          <HostBindings />
          <BindingRows onOpenCodeFile={onOpenCodeFile} />
          {mode === "mapping" && <Libraries />}
        </section>
        <details className="p-4">
          <summary className="cursor-pointer text-sm font-semibold">4. 运行选项、文字编码与画面范围</summary>
          <RuntimeOptions />
        </details>
      </div>
      <Dialog open={!!pending} onOpenChange={(open) => { if (!open) setPending(null); }}>
        {pending && (
          <DialogContent
            title={`切换为「${"preset" in pending.change ? architectures[pending.change.preset.mode][0] : channels[pending.change.kind][0]}」？`}
            description={"preset" in pending.change
              ? "将清除以下架构专属配置。前缀、封帧通道、运行选项、画面、手写文件和基底覆写不变。"
              : "将清除以下发送配置。业务图、运行时和手写文件不变。"}
          >
            <ul className="max-h-[40vh] list-disc space-y-1 overflow-auto break-all pl-4 text-xs">
              {pending.items.map((item, i) => <li key={i}>{item}</li>)}
            </ul>
            <div className="mt-4 flex justify-end gap-2">
              <Button onClick={() => setPending(null)}>取消</Button>
              <Button variant="danger" onClick={() => apply(pending.change)}>清除并切换</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
