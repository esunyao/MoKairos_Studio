import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/Dialog";
import { Badge, Input } from "@/components/ui/Primitives";
import { toast } from "@/components/ui/toast";
import { sliceUtf8Bytes, validateCodePath } from "@/domain/codegen/profileSerializer";
import type { CodeFileLocation } from "@/domain/codegen/types";
import { useCodefileSync } from "@/hooks/useCodefileSync";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { CodeFileTree, FileSidebar } from "./CodeFileTree";
import { GeneratedPreview, codeLanguage, previewMessages } from "./GeneratedPreview";
import { MonacoCodeEditor } from "./MonacoCodeEditor";
import { updateMonacoCompletionContext } from "./monacoSetup";

type Jump = CodeFileLocation & { nonce: number };

export function CodeTab({ initialFile }: { initialFile?: Jump }) {
  const prefix = useCodegenStore((s) => s.profile.prefix);
  const codeFiles = useCodegenStore((s) => s.codeFiles);
  const libOverrides = useCodegenStore((s) => s.libOverrides);
  const templates = useCodegenStore((s) => s.builtinBaseTemplates);
  const previewFiles = useCodegenStore((s) => s.previewFiles);
  const status = useCodegenStore((s) => s.previewStatus);
  const diagnostics = useCodegenStore((s) => s.previewDiagnostics);
  const parsedFiles = useCodegenStore((s) => s.parsedFiles);
  const overrideBaseTemplate = useCodegenStore((s) => s.overrideBaseTemplate);
  const resetBaseTemplate = useCodegenStore((s) => s.resetBaseTemplate);
  const deleteCodeFile = useCodegenStore((s) => s.deleteCodeFile);
  const blocked = useCodegenStore((s) => !!s.blockedProfile);
  const codeNames = useMemo(() => Object.keys(codeFiles).sort(), [codeFiles]);
  const libNames = useMemo(() => [...new Set([...Object.keys(templates), ...Object.keys(libOverrides)])].sort(), [templates, libOverrides]);
  const previewNames = useMemo(() => status === "ready" ? Object.keys(previewFiles).sort() : [], [previewFiles, status]);
  const publicHeader = status === "ready" ? previewFiles[`include/${prefix}.h`] ?? "" : "";
  useEffect(() => updateMonacoCompletionContext(prefix, publicHeader, parsedFiles), [prefix, publicHeader, parsedFiles]);

  const [selection, setSelection] = useState<Jump | undefined>(initialFile);
  const lastJump = useRef(initialFile?.nonce);
  const [action, setAction] = useState<"create" | "remove" | "reset">();
  const [newPath, setNewPath] = useState("");
  useEffect(() => {
    if (initialFile && lastJump.current !== initialFile.nonce) {
      lastJump.current = initialFile.nonce;
      setSelection((prev) => ({ ...initialFile, nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }, [initialFile]);
  function select(file: CodeFileLocation) {
    setSelection((prev) => ({ ...file, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  const active: Jump | undefined = selection ?? (codeNames[0] ? { group: "code", path: codeNames[0], nonce: 0 } : undefined);
  const group = active?.group;
  const path = active?.path ?? "";
  const overridden = group === "lib" && libOverrides[path] !== undefined;
  const readOnly = blocked || (group === "lib" && !overridden);
  const content = group === "lib" ? libOverrides[path] ?? templates[path] : codeFiles[path];
  const { edit, saveAndSync } = useCodefileSync(group === "code" ? path : undefined);
  const fn = group === "code" && active?.line ? parsedFiles[path]?.functions.find((item) => item.startLine === active.line) : undefined;
  const signature = useMemo(() => fn && content !== undefined ? sliceUtf8Bytes(content, fn.startByte, fn.bodyStartByte).trim() : undefined, [fn, content]);
  const pathError = newPath && validateCodePath(newPath, codeNames);

  function createFile() {
    const store = useCodegenStore.getState();
    const error = validateCodePath(newPath, Object.keys(store.codeFiles));
    if (error) return toast.warn(error);
    void store.updateCodeFile(newPath, "").catch((err) => {
      toast.error(`无法解析 code/${newPath}`, { description: err instanceof Error ? err.message : String(err) });
    });
    select({ group: "code", path: newPath });
    setAction(undefined);
    setNewPath("");
  }

  const createButton = !blocked && (
    <Button size="sm" variant="secondary" onClick={() => setAction("create")}><Plus className="size-3" />新建源码</Button>
  );

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 overflow-hidden">
      <FileSidebar wide>
        <CodeFileTree group="code" selected={active} paths={codeNames} parsedFiles={parsedFiles} diagnostics={diagnostics} onSelect={select}>
          <div className="my-1">{createButton}</div>
        </CodeFileTree>
        <CodeFileTree group="lib" selected={active} paths={libNames} overrides={libOverrides} diagnostics={diagnostics} onSelect={select} empty="没有可用模板。" />
        <CodeFileTree group="preview" selected={active} paths={previewNames} diagnostics={diagnostics} onSelect={select} empty={previewMessages[status]} />
      </FileSidebar>
      {group === "preview" ? (
        <GeneratedPreview status={status} path={path} content={previewFiles[path]} line={active?.line} jumpNonce={active?.nonce} />
      ) : !active || content === undefined ? (
        <div className="m-auto max-w-sm space-y-3 p-5 text-xs leading-relaxed text-[var(--mk-text-secondary)]">
          <h3 className="text-sm font-semibold text-[var(--mk-text-primary)]">{active ? `找不到 ${path}` : "还没有手写源码"}</h3>
          <p>在 .c 中定义非静态函数，即可在节点编排中连接参数。头文件放声明，C++ 方法通过配置向导映射。</p>
          {createButton}
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--mk-bg-canvas)]">
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--mk-border-subtle)] bg-[var(--mk-bg-panel)] px-3 py-1.5 text-xs">
            <code className="min-w-0 flex-1 basis-40 break-all text-[var(--mk-text-primary)]">{group}/{path}</code>
            {readOnly && <Badge tone="neutral">只读</Badge>}
            {overridden && <Badge tone="warn">工程覆写</Badge>}
            {!blocked && group === "lib" && (overridden ? (
              <Button variant="ghost" size="sm" onClick={() => setAction("reset")}>
                <RotateCcw className="size-3.5" />{templates[path] === undefined ? "移除覆写" : "恢复内置模板"}
              </Button>
            ) : (
              <Button size="sm" onClick={() => overrideBaseTemplate(path, content)}><Copy className="size-3.5" />复制为工程覆写</Button>
            ))}
            {!blocked && group === "code" && (
              <>
                <Button variant="ghost" size="sm" onClick={() => setAction("remove")}><Trash2 className="size-3.5" />删除</Button>
                <Button variant="primary" size="sm" onClick={saveAndSync}><Save className="size-3.5" />保存并同步</Button>
              </>
            )}
          </div>
          {fn && <div className="max-h-24 overflow-auto px-3 py-1 text-xs text-[var(--mk-text-secondary)]">
            <code className="break-all whitespace-pre-wrap">{signature}</code>
            <span className="ml-2 text-[var(--mk-status-warn)]">{fn.unsupportedReason}</span>
          </div>}
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <MonacoCodeEditor key={`${group}/${path}`} value={content} language={codeLanguage(path)} readOnly={readOnly}
              jumpLine={active.line} jumpNonce={active.nonce}
              onChange={readOnly ? undefined : group === "code" ? edit : (text) => overrideBaseTemplate(path, text)}
              onSave={readOnly ? undefined : group === "code" ? saveAndSync : () => toast.success("已同步模板覆写，保存工程包后写入磁盘")}
            />
          </div>
          {!readOnly && <div className="border-t border-[var(--mk-border-subtle)] px-3 py-1 text-[11px] text-[var(--mk-text-muted)]">
            编辑已写入工程内存，保存工程包后写入磁盘。{group === "code" && (/\.c$/i.test(path) ? "Ctrl / ⌘ + S 立即同步函数签名。" : "仅 .c 中的非静态定义可直接接线。")}
          </div>}
        </div>
      )}
      <Dialog open={!!action} onOpenChange={(open) => { if (!open) setAction(undefined); }}>
        {action === "create" ? (
          <DialogContent title="新建源码" description="以 / 分隔目录。支持 .c、.h、.cpp 和 .hpp。">
            <form onSubmit={(event) => { event.preventDefault(); createFile(); }} className="space-y-3">
              <label className="block space-y-1 text-xs">相对路径
                <Input autoFocus value={newPath} onChange={(e) => setNewPath(e.target.value)} className="font-mono" placeholder="logic/power.c" />
              </label>
              {pathError && <p role="alert" className="text-xs text-[var(--mk-status-error)]">{pathError}</p>}
              <div className="flex justify-end gap-2">
                <DialogClose asChild><Button>取消</Button></DialogClose>
                <Button type="submit" variant="primary" disabled={!newPath || !!pathError || blocked}>创建文件</Button>
              </div>
            </form>
          </DialogContent>
        ) : (
          <DialogContent title={action === "remove" ? "删除源码？" : "移除工程覆写？"}
            description={`将移除 ${path}。${action === "remove" ? "引用该文件的节点需要重新选择函数。" : "该模板的工程修改将丢失。"}`}>
            <div className="flex justify-end gap-2">
              <DialogClose asChild><Button>取消</Button></DialogClose>
              <Button variant="danger" disabled={blocked} onClick={() => {
                if (action === "remove") deleteCodeFile(path);
                else resetBaseTemplate(path);
                if (action === "remove" || templates[path] === undefined) setSelection(undefined);
                setAction(undefined);
              }}>确认移除</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
