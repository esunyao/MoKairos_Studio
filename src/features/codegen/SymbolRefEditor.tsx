import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SimpleSelect } from "@/components/ui/Controls";
import { Input } from "@/components/ui/Primitives";
import { toast } from "@/components/ui/toast";
import { isCIdentifier } from "@/domain/codegen/profileValidation";
import type { CallArg, CallSpec, SymbolRef } from "@/domain/codegen/types";
import { EditableName } from "./EditableName";
import { VALUE_TYPES } from "./useBusinessGraph";

interface HostOptions {
  defaultArgs: CallArg[];
  expressionHint: string;
  renderSource: (arg: CallArg, index: number) => ReactNode;
}

interface SymbolRefEditorProps {
  value: SymbolRef;
  mode?: "business" | "direct";
  host?: HostOptions;
  onChange: (next: SymbolRef, renames?: Record<string, string>) => void;
}

const businessTypes = VALUE_TYPES.map((type) => ({ value: type, label: type }));
const hostTypes = [
  "uint16_t", "uint32_t", "size_t", "const uint8_t*", "const void*", "uint8_t*", "void*", ...VALUE_TYPES,
].map((type) => ({ value: type, label: type }));

/** Split only the restricted call path. Free-form expressions are never interpreted as ports. */
function CalleeFields({ callee, onChange }: { callee: string; onChange: (next: string) => void }) {
  const member = /^(.*)(->|\.)([^.>]*)$/.exec(callee);
  const [preferred, setPreferred] = useState(".");
  const object = member?.[1] ?? "";
  const operator = member?.[2] ?? preferred;
  const method = member?.[3] ?? callee;
  const join = (base: string, op: string, name: string) => onChange(base ? `${base}${op}${name}` : name);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-[1_1_155px] space-y-1">
        <span>对象路径（可选）</span>
        <Input className="font-mono" value={object} onChange={(e) => join(e.target.value, operator, method)} />
      </label>
      <label className="w-20 space-y-1">
        <span>访问符</span>
        <SimpleSelect
          options={[{ value: ".", label: "." }, { value: "->", label: "->" }]}
          value={operator}
          onValueChange={(next) => {
            setPreferred(next);
            if (object) join(object, next, method);
          }}
        />
      </label>
      <label className="min-w-0 flex-[1_1_168px] space-y-1">
        <span>函数名（不含括号）</span>
        <Input className="font-mono" value={method} onChange={(e) => join(object, operator, e.target.value)} />
      </label>
    </div>
  );
}

function Signature({ call, host, onChange }: {
  call: CallSpec;
  host?: HostOptions;
  onChange: (args: CallArg[], renames?: Record<string, string>) => void;
}) {
  const { args } = call;
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<CallArg["type"]>();
  const types = host ? hostTypes : businessTypes;
  const name = newName.trim();
  const checkName = (proposed: string) => {
    if (!isCIdentifier(proposed) || args.some((a) => a.name === proposed)) {
      toast.error("参数名必须是不重复的 C 标识符，不能使用关键字");
      return false;
    }
    return true;
  };
  const reorder = (from: number, to: number) => {
    const next = args.slice();
    [next[from], next[to]] = [next[to], next[from]];
    onChange(next);
  };
  const add = () => {
    if (!newType || !checkName(name)) return;
    onChange([...args, { name, type: newType }]);
    setNewName("");
    setNewType(undefined);
  };
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span>形参顺序 · {args.length ? `${args.length} 项` : "无参数"}</span>
        {!host && <span>在各业务图的调用节点上选择来源。</span>}
      </div>
      {args.map((arg, index) => (
        <div key={index} className="flex flex-wrap items-start gap-2 border-t border-[var(--mk-border-subtle)] pt-2">
          <label className="min-w-0 flex-[1_1_100px] space-y-1">
            <span>参数名 {index + 1}</span>
            <EditableName
              label={`参数名 ${index + 1}`}
              value={arg.name}
              onCommit={(next) => {
                if (!checkName(next)) return;
                const changed = args.slice();
                changed[index] = { ...arg, name: next };
                onChange(changed, { [arg.name]: next });
              }}
            />
          </label>
          <label className="min-w-0 flex-[1_1_132px] space-y-1">
            <span>类型</span>
            <SimpleSelect
              value={arg.type} options={types}
              onValueChange={(type) => {
                if (type === arg.type) return;
                const changed = args.slice();
                changed[index] = { name: arg.name, type: type as CallArg["type"] };
                onChange(changed);
              }}
            />
          </label>
          {host?.renderSource(arg, index)}
          <div className="flex shrink-0 items-center pt-5">
            <Button variant="ghost" size="icon" aria-label={`上移参数 ${arg.name}`} disabled={!index} onClick={() => reorder(index, index - 1)}>
              <ArrowUp className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={`下移参数 ${arg.name}`} disabled={index === args.length - 1} onClick={() => reorder(index, index + 1)}>
              <ArrowDown className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={`删除参数 ${arg.name}`} onClick={() => onChange(args.filter((_, i) => i !== index))}>
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-end gap-2 border-t border-dashed border-[var(--mk-border-strong)] pt-2">
        <label className="min-w-0 flex-[1_1_110px] space-y-1">
          <span>新参数名</span>
          <Input className="font-mono" value={newName} onChange={(e) => setNewName(e.target.value)} />
        </label>
        <label className="min-w-0 flex-[1_1_132px] space-y-1">
          <span>新参数类型</span>
          <SimpleSelect options={types} value={newType ?? ""} onValueChange={(type) => setNewType(type as CallArg["type"])} />
        </label>
        <Button size="sm" disabled={!name || !newType} onClick={add}><Plus className="size-3.5" />添加参数</Button>
      </div>
    </div>
  );
}

/** Shared by business declarations, direct value bindings and communication/runtime slots. */
export function SymbolRefEditor({ value, mode = "business", host, onChange }: SymbolRefEditorProps) {
  const { call, expr, symbol, lang, include, decl, optional } = value;
  const form = call ? "call" : expr != null ? "expr" : "symbol";
  const changeForm = (next: string) => {
    if (next === form) return;
    const shared = { lang, include, decl, optional };
    if (next === "call") onChange({ ...shared, call: { callee: "", args: host?.defaultArgs ?? [] } });
    else if (next === "symbol") onChange({ ...shared, symbol: "" });
    else onChange({ ...shared, expr: "" });
  };
  return (
    <div className="min-w-0 space-y-3 text-[11px] text-[var(--mk-text-secondary)]">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-[1_1_134px] space-y-1">
          <span>引用方式</span>
          <SimpleSelect value={form} onValueChange={changeForm} options={[
            { value: "call", label: mode === "direct" ? "零参调用" : "结构化调用" },
            { value: "symbol", label: "已有符号" },
            { value: "expr", label: "高级表达式" },
          ]} />
        </label>
        <label className="w-20 space-y-1">
          <span>语言</span>
          <SimpleSelect
            options={[{ value: "c", label: "C" }, { value: "cpp", label: "C++" }]}
            value={lang}
            onValueChange={(v) => onChange({ ...value, lang: v === "cpp" ? "cpp" : "c" })}
          />
        </label>
        <label className="min-w-0 flex-[2_1_178px] space-y-1">
          <span>声明头文件（#include 内的相对路径）</span>
          <Input className="font-mono" value={include ?? ""} onChange={(e) => onChange({ ...value, include: e.target.value || undefined })} />
        </label>
      </div>
      {call ? (
        <>
          <CalleeFields callee={call.callee} onChange={(callee) => onChange({ ...value, call: { ...call, callee } })} />
          {mode !== "direct" && <Signature call={call} host={host} onChange={(args, renames) => onChange({ ...value, call: { ...call, args } }, renames)} />}
        </>
      ) : (
        <label className="block space-y-1">
          <span>{form === "symbol" ? (host?.defaultArgs.length ? "函数符号（按固定顺序传参）" : "值符号（不附加括号）") : "访问表达式（不解析为可连线参数）"}</span>
          <Input
            className="font-mono" value={form === "symbol" ? symbol ?? "" : expr ?? ""}
            onChange={(e) => onChange({ ...value, [form]: e.target.value })}
          />
          {host && <span className="block">{host.expressionHint}</span>}
        </label>
      )}
      <details open={!!decl}>
        <summary className="cursor-pointer">前向声明（可选，优先使用宿主头文件）</summary>
        <label className="mt-2 block space-y-1">
          <span>可见的 extern 声明或函数原型</span>
          <Input className="font-mono" value={decl ?? ""} onChange={(e) => onChange({ ...value, decl: e.target.value || undefined })} />
        </label>
      </details>
    </div>
  );
}
