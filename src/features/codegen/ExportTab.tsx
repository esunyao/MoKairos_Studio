import { useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, Archive, Copy, FileCode2, FolderOutput } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Controls";
import { Badge } from "@/components/ui/Primitives";
import { cn } from "@/components/ui/cn";
import { toast } from "@/components/ui/toast";
import type { CodeFileLocation, CodegenDiagnostic } from "@/domain/codegen/types";
import { useCodegenExport } from "@/hooks/useCodegenExport";
import { exportCurrentAsJson, exportCurrentAsRmui } from "@/services/projectActions";
import { useAppStore } from "@/stores/useAppStore";
import { useCanvasStore } from "@/stores/useCanvasStore";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { useDocumentStore } from "@/stores/useDocumentStore";
import { useProjectStore } from "@/stores/useProjectStore";
import { CodeFileTree, FileSidebar, diagnosticFile } from "./CodeFileTree";
import { GeneratedPreview, previewMessages } from "./GeneratedPreview";

export function ExportTab({ onJumpToCode, onJumpToFlow }: {
  onJumpToCode: (file: CodeFileLocation) => void;
  onJumpToFlow: (flowId: string, nodeId?: string) => void;
}) {
  const filePath = useProjectStore((s) => s.filePath);
  const projectDirty = useProjectStore((s) => s.isDirty);
  const codegenDirty = useCodegenStore((s) => s.isDirty);
  const profile = useCodegenStore((s) => s.profile);
  const files = useCodegenStore((s) => s.previewFiles);
  const diagnostics = useCodegenStore((s) => s.previewDiagnostics);
  const status = useCodegenStore((s) => s.previewStatus);
  const blocked = useCodegenStore((s) => !!s.blockedProfile);
  const setActiveSubTab = useCodegenStore((s) => s.setActiveSubTab);
  const setView = useAppStore((s) => s.setView);
  const setActiveFrame = useDocumentStore((s) => s.setActiveFrame);
  const setSelectedIds = useCanvasStore((s) => s.setSelectedIds);
  const {
    busy, lastCmakeSnippet, lastCmakePath, lastSourcesDir, lastCustomPath,
    handleSaveMkui, handleExportCmake, handleExportSources,
  } = useCodegenExport();

  const [includeCustomScaffold, setIncludeCustomScaffold] = useState(true);
  const [selected, setSelected] = useState<CodeFileLocation>();
  const [showDiagnostics, setShowDiagnostics] = useState(true);
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warnCount = diagnostics.length - errorCount;
  const paths = useMemo(() => status === "ready" ? Object.keys(files).sort() : [], [files, status]);
  const header = `include/${profile.prefix}.h`;
  const path = selected && files[selected.path] !== undefined ? selected.path : files[header] !== undefined ? header : paths[0];
  const ready = !blocked && status === "ready" && !!paths.length && !errorCount;
  const summary = ready ? "配置检查通过，仍需在目标工程编译" : previewMessages[status];
  const libraries = [...new Set(profile.libraries)].join("、");

  function jump(diag: CodegenDiagnostic) {
    if (diag.flowId) return onJumpToFlow(diag.flowId, diag.nodeId);
    const file = diagnosticFile(diag);
    if (file) return onJumpToCode(file);
    if (diag.frameId || diag.graphicId) {
      if (diag.frameId) setActiveFrame(diag.frameId);
      if (diag.graphicId) setSelectedIds([diag.graphicId]);
      setView("design");
      return;
    }
    setActiveSubTab("wizard");
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden text-xs text-[var(--mk-text-primary)]">
      <FileSidebar label="打包与导出" wide>
        <section className="space-y-2 px-1 text-[11px] leading-relaxed text-[var(--mk-text-secondary)]">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={ready ? "ok" : errorCount ? "error" : "neutral"}>{profile.mode === "api" ? "公开 API" : "映射已有库"}</Badge>
            <code>{profile.prefix}</code>
          </div>
          <div>{profile.transport.kind === "payload" ? "已有协议库接收载荷" : "已有串口接收整帧"}</div>
          <p className="break-all">{filePath?.replace(/\\/g, "/").split("/").pop() || "未保存草稿"}
            {(projectDirty || codegenDirty) && <span className="ml-1.5 text-[var(--mk-status-warn)]">有未保存修改</span>}
          </p>
          <p>保存设计、配置、手写文件和基底覆写。配置未完成时也能保存草稿。</p>
          <Button variant="primary" className="w-full" disabled={busy} onClick={() => void handleSaveMkui()}>
            <Archive className="size-3.5" /> 保存工程包 (.mkui)
          </Button>
        </section>
        <section className="space-y-2 border-t border-[var(--mk-border-subtle)] px-1 pt-3 text-[11px] leading-relaxed text-[var(--mk-text-secondary)]">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mk-text-primary)]"><FileCode2 className="size-4" />用 CMake 接入</h3>
          <p>把最新工程包放进固件的 ui/ 目录，导出模块后，将调用片段复制到固件 CMakeLists.txt，并替换固件目标名。</p>
          {libraries && <p className="break-all">片段还会链接：<code>{libraries}</code>。需先在固件工程中定义这些目标。</p>}
          <Button className="w-full" disabled={busy || !ready} onClick={() => void handleExportCmake()}>导出 MoKairosUI.cmake…</Button>
          {lastCmakePath && <p className="break-all font-mono">已写入：{lastCmakePath}</p>}
          {lastCmakeSnippet && <>
            <Button size="xs" variant="ghost" onClick={async () => {
              try {
                await navigator.clipboard.writeText(lastCmakeSnippet);
                toast.success("已复制 CMake 调用片段");
              } catch {
                toast.error("无法访问剪贴板，请手动复制下方片段");
              }
            }}><Copy className="size-3" />复制到固件 CMakeLists.txt</Button>
            <pre className="select-text whitespace-pre-wrap break-all rounded-[var(--mk-radius-sm)] bg-[var(--mk-bg-code)] p-2 font-mono">{lastCmakeSnippet}</pre>
          </>}
        </section>
        <section className="space-y-2 border-t border-[var(--mk-border-subtle)] px-1 pt-3 text-[11px] leading-relaxed text-[var(--mk-text-secondary)]">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mk-text-primary)]"><FolderOutput className="size-4" />直接导出 C/C++</h3>
          <p>只同步所选目录下的 generated/，会覆盖同名文件并清理清单外文件。不要在其中保存手写代码。</p>
          {libraries && <p className="break-all">固件还需自行链接：<code>{libraries}</code>。</p>}
          <label className="flex items-center justify-between gap-2">
            首次创建钩子骨架
            <Switch aria-label="首次创建钩子骨架" checked={includeCustomScaffold} onCheckedChange={setIncludeCustomScaffold} />
          </label>
          {includeCustomScaffold ? (
            <p className="break-all">仅在不存在时创建同级 custom/{profile.prefix}_custom.c，不覆盖已有文件。</p>
          ) : profile.custom_hooks && (
            <p className="text-[var(--mk-status-warn)]">已启用钩子，宿主需实现 {profile.prefix}_custom_on_session_start、{profile.prefix}_custom_on_frame_ready 和 {profile.prefix}_custom_on_tick。</p>
          )}
          <Button className="w-full" disabled={busy || !ready} onClick={() => void handleExportSources(includeCustomScaffold)}>导出源码到目录…</Button>
          {lastSourcesDir && <p className="break-all font-mono">最近导出：{lastSourcesDir}</p>}
          {lastCustomPath && <p className="break-all font-mono">钩子骨架：{lastCustomPath}</p>}
        </section>
        <div className="flex gap-2 border-t border-[var(--mk-border-subtle)] px-1 pt-3">
          <Button size="sm" className="flex-1" onClick={() => void exportCurrentAsRmui()}>导出 .rmui</Button>
          <Button size="sm" className="flex-1" onClick={() => void exportCurrentAsJson()}>导出 .json</Button>
        </div>
      </FileSidebar>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <section className="flex max-h-[35%] min-h-0 flex-col border-b border-[var(--mk-border-subtle)] bg-[var(--mk-bg-surface)]/80">
          <button type="button" aria-expanded={showDiagnostics} onClick={() => setShowDiagnostics(!showDiagnostics)}
            className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-[var(--mk-bg-surface-hover)]">
            <span className="font-semibold">{showDiagnostics ? "收起诊断" : "展开诊断"}</span>
            <Badge tone={errorCount ? "error" : "neutral"}>{errorCount} 错误</Badge>
            <Badge tone={warnCount ? "warn" : "neutral"}>{warnCount} 警告</Badge>
            <span role="status" className="min-w-0 flex-1 basis-48 text-[11px] text-[var(--mk-text-secondary)]">{summary}</span>
          </button>
          {showDiagnostics && !!diagnostics.length && <div className="min-h-0 space-y-1 overflow-y-auto px-2 pb-2">
            {diagnostics.map((diag, i) => {
              const error = diag.severity === "error";
              const Icon = error ? AlertCircle : AlertTriangle;
              return (
                <button key={`${diag.code}-${i}`} type="button" onClick={() => jump(diag)}
                  className={cn("flex w-full items-start gap-2 rounded-[var(--mk-radius-sm)] px-2 py-1.5 text-left hover:underline",
                    error ? "bg-[var(--mk-status-error-tint)]" : "bg-[var(--mk-status-warn-tint)]")}>
                  <Icon className={cn("mt-0.5 size-3.5 shrink-0", error ? "text-[var(--mk-status-error)]" : "text-[var(--mk-status-warn)]")} />
                  <span className="min-w-0 flex-1 break-all">
                    <code className="block text-[11px]">{diag.code} · {diag.location || diag.file}{diag.line && `:${diag.line}`}</code>
                    {diag.message}
                    {diag.detail && <span className="block text-[11px] text-[var(--mk-text-muted)]">{diag.detail}</span>}
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--mk-accent-primary)]">定位</span>
                </button>
              );
            })}
          </div>}
        </section>
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {!!paths.length && <FileSidebar>
            <CodeFileTree group="preview" paths={paths} selected={{ group: "preview", path }} onSelect={setSelected} diagnostics={diagnostics} />
          </FileSidebar>}
          <GeneratedPreview status={status} path={path} content={files[path]} line={selected && selected.path === path ? selected.line : undefined} />
        </div>
      </div>
    </div>
  );
}
