import { Button } from "@/components/ui/Button";
import { SimpleSelect, Switch } from "@/components/ui/Controls";
import { Badge, Input } from "@/components/ui/Primitives";
import { isValidCallSource } from "@/domain/codegen/profileSerializer";
import type { CallArg, CallSpec, CodegenProfile, SymbolRef } from "@/domain/codegen/types";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { SymbolRefEditor } from "./SymbolRefEditor";
import { reportBindingError, symbolText } from "./useBusinessGraph";

const descriptions = {
  send: ["发送载荷", "命令号、带交互头的载荷、载荷字节数各接一次。"],
  write: ["写入整帧", "整帧缓冲区和整帧字节数各接一次。"],
  crc8: ["CRC8", "默认内置。外部函数返回 void，原地写入帧头校验。"],
  crc16: ["CRC16", "默认内置。外部函数返回 void，原地写入整帧校验。"],
  seq: ["帧序号", "默认独立递增。共用串口可改用宿主分配的下一个 uint8_t 序号。"],
  robot_id: ["机器人 ID", "读取本机 uint16_t ID。已有对象字段用高级表达式，零参函数用结构化调用。"],
  online: ["在线判断", "非零表示在线。未配置时按 robot_id != 0 判断。"],
  port_ready: ["端口就绪", "非零表示可发，零则延迟。未配置时按就绪处理。"],
  now_ms: ["毫秒时钟", "返回 uint32_t 毫秒数。配置后额外生成 poll_auto()。"],
  lock: ["进入临界区", "返回 void，与 unlock 成对配置。"],
  unlock: ["退出临界区", "返回 void，与 lock 成对配置。"],
} as const;
export type HostSlot = keyof typeof descriptions;
type TransportSlot = "send" | "write" | "crc8" | "crc16" | "seq";
const runtimeSlots = ["robot_id", "online", "port_ready", "now_ms", "lock", "unlock"] as const;
const payloadSlots: HostSlot[] = ["send", ...runtimeSlots];
const frameSlots: HostSlot[] = ["write", ...runtimeSlots, "crc8", "crc16", "seq"];

// A signature describes the ABI, not a connection. Sources remain empty until explicitly chosen.
const frameArgs: Partial<Record<HostSlot, CallArg[]>> = {
  send: [{ name: "cmd_id", type: "uint16_t" }, { name: "data", type: "const uint8_t*" }, { name: "len", type: "size_t" }],
  write: [{ name: "buf", type: "const uint8_t*" }, { name: "len", type: "size_t" }],
  crc8: [{ name: "buf", type: "uint8_t*" }, { name: "len", type: "size_t" }],
  crc16: [{ name: "buf", type: "uint8_t*" }, { name: "len", type: "size_t" }],
};
const sourceLabels: Record<string, string> = {
  cmd_id: "cmd_id · 0x0301", data: "data · 载荷", buf: "buf · 缓冲区", len: "len · 字节数",
};

function isTransport(slot: HostSlot): slot is TransportSlot {
  return slot === "send" || slot === "write" || slot === "crc8" || slot === "crc16" || slot === "seq";
}

export function newReference(slot: HostSlot): SymbolRef {
  if (slot === "robot_id") return { lang: "cpp", expr: "" };
  return { lang: "cpp", call: { callee: "", args: frameArgs[slot] ?? [] } };
}

export function hostSlots(profile: CodegenProfile): HostSlot[] {
  if (profile.mode !== "mapping") return [];
  return profile.transport.kind === "payload" ? payloadSlots : frameSlots;
}

export function hostRef(profile: CodegenProfile, slot: HostSlot): SymbolRef | undefined {
  const value = isTransport(slot) ? profile.transport[slot] : profile.runtime[slot];
  return typeof value === "string" ? undefined : value;
}

function replaceHostRef(profile: CodegenProfile, slot: HostSlot, ref?: SymbolRef): CodegenProfile {
  if (!isTransport(slot)) return { ...profile, runtime: { ...profile.runtime, [slot]: ref } };
  const transport = { ...profile.transport };
  if (slot === "send" || slot === "write") {
    transport[slot] = ref;
    if (ref?.call || !ref) transport.send_ok = undefined;
  } else {
    transport[slot] = ref ?? (slot === "seq" ? "own" : "builtin");
  }
  return { ...profile, transport };
}

/** Only concrete sources become canvas output ports. New constants and pointers are entered in the row. */
export function hostSources(profile: CodegenProfile, slot: HostSlot, arg: CallArg) {
  const options: { value: string; label: string }[] = [];
  const lang = hostRef(profile, slot)?.lang ?? "cpp";
  for (const { name } of frameArgs[slot] ?? []) {
    if (isValidCallSource(slot, { ...arg, source: name }, lang, profile.symbols)) {
      options.push({ value: name, label: sourceLabels[name] });
    }
  }
  const seen = new Set<string>();
  for (const sym of profile.symbols) {
    const value = `symbol:${sym.id}`;
    if (!seen.has(value) && isValidCallSource(slot, { ...arg, source: value }, lang, [sym])) {
      seen.add(value);
      options.push({ value, label: sym.label ? `${sym.label} · ${sym.id}` : sym.id });
    }
  }
  if (arg.type === "void*") options.push({ value: "null", label: lang === "cpp" ? "nullptr" : "NULL" });
  for (const other of hostSlots(profile)) {
    const ref = hostRef(profile, other);
    for (const { source } of ref?.call?.args ?? []) {
      if (!source || seen.has(source)) continue;
      const pointer = source.startsWith("context:");
      if (pointer ? ref?.lang !== lang : !source.startsWith("literal:")) continue;
      if (!isValidCallSource(slot, { ...arg, source }, lang, profile.symbols)) continue;
      seen.add(source);
      options.push({ value: source, label: `${pointer ? "上下文" : "常量"} · ${source.slice(8)}` });
    }
  }
  return options;
}

function changeSource(profile: CodegenProfile, slot: HostSlot, index: number, source: string | null, draft: boolean) {
  const ref = hostRef(profile, slot) ?? newReference(slot);
  const call = ref.call;
  if (!hostSlots(profile).includes(slot) || !call?.args[index]) throw new Error("当前参数不可连接");
  const arg = call.args[index];
  if (arg.source === (source ?? undefined)) return profile;
  if (source !== null && !draft) {
    if (!isValidCallSource(slot, { ...arg, source }, ref.lang, profile.symbols)) {
      throw new Error(`${slot}.${arg.name} 不能接收 ${source}，请检查来源、语言和参数类型`);
    }
    if (frameArgs[slot]?.some((a) => a.name === source) && call.args.some((a) => a.source === source)) {
      throw new Error(`${source} 只能使用一次，请先断开原连接`);
    }
  }
  const args = call.args.slice();
  args[index] = { ...arg, source: source ?? undefined };
  return replaceHostRef(profile, slot, { ...ref, call: { ...call, args } });
}

export function setHostSource(profile: CodegenProfile, slot: HostSlot, index: number, source: string | null): CodegenProfile {
  return changeSource(profile, slot, index, source, false);
}

export function hostInvocation(profile: CodegenProfile, slot: HostSlot): string {
  const ref = hostRef(profile, slot);
  if (!ref) return "待配置";
  if (!ref.call) {
    const args = frameArgs[slot];
    if (ref.symbol && args) return `${ref.symbol}(${args.map((a) => a.name).join(", ")})`;
    return symbolText(ref) || "待配置";
  }
  const args = ref.call.args.map(({ source, type }) => {
    if (!source) return "?";
    if (source === "null") return ref.lang === "cpp" ? "nullptr" : "NULL";
    if (source.startsWith("symbol:")) return symbolText(profile.symbols.find((s) => s.id === source.slice(7))?.ref) || "?";
    if (source.startsWith("context:")) return source.slice(8) || "?";
    if (source.startsWith("literal:")) return type === "text" ? JSON.stringify(source.slice(8)) : source.slice(8) || "?";
    return source;
  });
  return `${ref.call.callee || "?"}(${args.join(", ")})`;
}

function SourcePicker({ profile, slot, arg, index }: {
  profile: CodegenProfile;
  slot: HostSlot;
  arg: CallArg;
  index: number;
}) {
  const update = useCodegenStore((s) => s.updateProfile);
  const { type, source } = arg;
  const literal = source?.startsWith("literal:");
  const context = source?.startsWith("context:");
  const custom = literal || context;
  const options = hostSources(profile, slot, arg);
  const current = hostRef(profile, slot);
  const duplicate = frameArgs[slot]?.some((a) => a.name === source) && current?.call?.args.some((a, i) => i !== index && a.source === source);
  const valid = !!source && !duplicate && options.some((option) => option.value === source);
  const selected = custom ? (context ? "edit-context" : "edit-literal") : source || "";
  if (type === "void*" || context) options.push({ value: "edit-context", label: "填写上下文指针" });
  if (!type.endsWith("*") || literal) options.push({ value: "edit-literal", label: "填写常量" });
  if (source && !custom && !valid && !duplicate) options.push({ value: source, label: `已失效 · ${source}` });
  if (source) options.unshift({ value: "none", label: "断开连接" });
  const editValue = (value: string) => update((p) => changeSource(p, slot, index, value, true));
  const choose = (value: string) => {
    if (value === selected) return;
    if (value === "edit-context") return editValue("context:");
    if (value === "edit-literal") return editValue("literal:");
    try {
      update((p) => setHostSource(p, slot, index, value === "none" ? null : value));
    } catch (error) {
      reportBindingError(error);
    }
  };
  return (
    <div className="flex min-w-0 flex-[2_1_220px] items-start gap-2">
      <div className="min-w-0 flex-1 space-y-1.5">
        <label className="block space-y-1">
          <span>来源</span>
          <SimpleSelect value={selected} options={options} onValueChange={choose} placeholder={options.length ? "未连接" : "该类型无可用来源"} />
        </label>
        {custom && (
          <label className="block space-y-1">
            <span>{context ? "已声明的指针路径" : type === "color" ? "颜色（0–8 或颜色名）" : type === "bool" ? "布尔值（true / false）" : `常量值（${type}）`}</span>
            <Input className="font-mono" value={source?.slice(8) ?? ""} onChange={(e) => editValue(`${context ? "context" : "literal"}:${e.target.value}`)} />
          </label>
        )}
      </div>
      <div className="shrink-0 space-y-2">
        <span className="block">绑定状态</span>
        <Badge tone={valid ? "ok" : "error"}>{valid ? "已连接" : !source ? "缺参" : duplicate ? "重复" : "无效"}</Badge>
      </div>
    </div>
  );
}

function SendResult({ profile, slot, refValue, onChange }: {
  profile: CodegenProfile;
  slot: "send" | "write";
  refValue: SymbolRef;
  onChange: (ref: SymbolRef) => void;
}) {
  const update = useCodegenStore((s) => s.updateProfile);
  const call = refValue.call;
  if (!call) {
    if (slot === "write") return <p>返回值须等于整帧字节数 len，否则视为故障。</p>;
    return (
      <label className="block space-y-1 text-[11px]">
        <span>高级成功判定 send_ok（留空时返回值必须等于载荷字节数）</span>
        <Input
          className="font-mono" value={profile.transport.send_ok ?? ""} placeholder="{ret} == {len}"
          onChange={(e) => update((p) => ({ ...p, transport: { ...p.transport, send_ok: e.target.value || undefined } }))}
        />
      </label>
    );
  }
  return (
    <div className="space-y-1.5 text-[11px] text-[var(--mk-text-secondary)]">
      <label className="block space-y-1">
        <span>发送返回值（必选）</span>
        <SimpleSelect
          value={call.result ?? ""} placeholder="选择返回语义"
          options={[
            { value: "bytes", label: "字节数 · 恰好 len" },
            ...(slot === "send" ? [{ value: "payload_plus_9", label: "整帧字节数 · 恰好 len + 9" }] : []),
            { value: "bool", label: "布尔值 · 真为接受，假为故障" },
            { value: "tx", label: `${profile.prefix}_tx_t · 接受 / 忙 / 故障` },
          ]}
          onValueChange={(result) => onChange({ ...refValue, call: { ...call, result: result as CallSpec["result"] } })}
        />
      </label>
      <p>按字节计数时，负数、零和短写都视为故障。忙请用 port_ready 或 TX_BUSY 表示。</p>
      {profile.transport.send_ok != null && <Button variant="danger" size="sm" onClick={() => onChange(refValue)}>清除冲突的 send_ok</Button>}
    </div>
  );
}

function HostEditor({ profile, slot }: { profile: CodegenProfile; slot: HostSlot }) {
  const update = useCodegenStore((s) => s.updateProfile);
  const stored = hostRef(profile, slot);
  const value = stored ?? newReference(slot);
  const sending = slot === "send" || slot === "write";
  const required = sending || slot === "robot_id";
  const [title, hint] = descriptions[slot];
  const defaultArgs = frameArgs[slot] ?? [];
  const expressionHint = defaultArgs.length
    ? `固定顺序 / 表达式占位符：${defaultArgs.map((a) => `{${a.name}}`).join("、")}`
    : "字段可直接读取；表达式调用函数时请写完整括号。";
  const save = (ref?: SymbolRef) => update((p) => replaceHostRef(p, slot, ref));
  const missing = value.call && defaultArgs.filter((a) => !value.call?.args.some((arg) => arg.source === a.name));
  const location = `${isTransport(slot) ? "transport" : "runtime"}.${slot}`;
  const diagnostics = useCodegenStore((s) => s.previewDiagnostics);
  const errors = diagnostics.filter((d) => d.severity === "error" && d.location.includes(location));
  return (
    <div className="min-w-0 space-y-2.5 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="font-semibold">{title}</strong><code>{location}</code>
          {required && <Badge tone={stored && symbolText(stored) ? "neutral" : "error"}>必填</Badge>}
        </div>
        {!required && (
          <label className="flex items-center gap-2 text-[11px] text-[var(--mk-text-secondary)]">
            使用外部{title}
            <Switch checked={!!stored} onCheckedChange={(enabled) => save(enabled ? newReference(slot) : undefined)} />
          </label>
        )}
      </div>
      <p className="text-[11px] text-[var(--mk-text-secondary)]">{hint}</p>
      {(required || stored) && (
        <>
          <SymbolRefEditor value={value} onChange={save} host={{
            defaultArgs,
            expressionHint,
            renderSource: (arg, index) => <SourcePicker profile={profile} slot={slot} arg={arg} index={index} />,
          }} />
          {sending && <SendResult profile={profile} slot={slot} refValue={value} onChange={save} />}
          {stored && (
            <div className="break-all bg-[var(--mk-bg-surface)] px-2 py-1.5 text-[11px]">
              {value.expr != null ? "表达式" : value.call || defaultArgs.length ? "调用预览" : "读取符号"}：<code>{hostInvocation(profile, slot)}</code>
            </div>
          )}
          {!!missing?.length && <p className="text-[11px] text-[var(--mk-status-error)]">尚未接入：{missing.map((arg) => arg.name).join("、")}</p>}
        </>
      )}
      {errors.map((d, i) => <p key={i} className="break-all text-[11px] text-[var(--mk-status-error)]">{d.message}</p>)}
    </div>
  );
}

function ApiPort({ profile }: { profile: CodegenProfile }) {
  const { prefix, transport } = profile;
  const send = transport.kind === "payload";
  const callbacks = [
    `uint16_t (*robot_id)(void* ctx)`,
    send ? `${prefix}_tx_t (*send)(void* ctx, uint16_t cmd_id, const uint8_t* data, size_t len)`
      : `${prefix}_tx_t (*write)(void* ctx, const uint8_t* buf, size_t len)`,
    "int (*online)(void* ctx)",
    "int (*port_ready)(void* ctx)",
  ];
  return (
    <div className="space-y-2 leading-relaxed text-[var(--mk-text-secondary)]">
      <p>通过 <code className="text-[var(--mk-text-primary)]">int {prefix}_init(const {prefix}_port_t* port)</code> 注入回调。只复制回调表，<code>void* ctx</code> 借用的实例须在 UI 使用期间一直存活。</p>
      <div className="divide-y divide-[var(--mk-border-subtle)] rounded-[var(--mk-radius-sm)] border border-[var(--mk-border-subtle)] bg-[var(--mk-bg-surface)]">
        {callbacks.map((signature, i) => (
          <div key={signature} className="flex items-center gap-3 px-2.5 py-1.5">
            <Badge tone={i < 2 ? "accent" : "neutral"}>{i < 2 ? "必填" : "可空"}</Badge>
            <code className="min-w-0 break-all text-[11px] text-[var(--mk-text-primary)]">{signature};</code>
          </div>
        ))}
      </div>
      <p>当前通道不使用 <code>{send ? "write" : "send"}</code>。发送回调返回接受、忙或故障；忙时保留待发送的更新。</p>
    </div>
  );
}

export function HostBindings({ slot }: { slot?: HostSlot }) {
  const profile = useCodegenStore((s) => s.profile);
  if (profile.mode === "api") return <ApiPort profile={profile} />;
  const slots = hostSlots(profile);
  if (slot && slots.includes(slot)) return <HostEditor key={slot} profile={profile} slot={slot} />;
  const [send, robotId, ...optional] = slots;
  return (
    <div className="min-w-0 divide-y divide-[var(--mk-border-subtle)]">
      <p className="pb-2 leading-relaxed text-[var(--mk-text-secondary)]">使用宿主已有实例，不复制对象，也不扫描工程头文件。按实际签名排列参数，复杂类型或重载请在宿主头文件中提供适配函数。</p>
      <HostEditor key={send} profile={profile} slot={send} />
      <HostEditor profile={profile} slot={robotId} />
      <details className="py-2.5">
        <summary className="cursor-pointer font-medium">可选调用：在线、端口、时钟与锁{send === "write" && "、CRC 和帧序号"}</summary>
        <div className="divide-y divide-[var(--mk-border-subtle)]">
          {optional.map((key) => <HostEditor key={key} profile={profile} slot={key} />)}
        </div>
      </details>
    </div>
  );
}
