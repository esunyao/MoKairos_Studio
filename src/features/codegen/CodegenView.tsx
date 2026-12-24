import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Code2,
  Cpu,
  Network,
  PackageCheck,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/Dialog";
import { saveCurrentProject } from "@/services/projectActions";
import { Badge } from "@/components/ui/Primitives";
import { cn } from "@/components/ui/cn";
import { LiquidGlassSurface } from "@/components/ui/liquid-glass";
import type { CodeFileLocation } from "@/domain/codegen/types";
import { useCodegenPreview } from "@/hooks/useCodegenPreview";
import { type CodegenSubTab, useCodegenStore } from "@/stores/useCodegenStore";
import { CodeTab } from "./CodeTab";
import { ExportTab } from "./ExportTab";
import { FlowTab } from "./FlowTab";
import { WizardTab } from "./WizardTab";

/**
 * 代码生成总工作台（向导配置 / React Flow 节点编排 / Monaco 纯代码与基底编辑 / 打包导出）
 */

const SUB_TABS: ReadonlyArray<{
  id: CodegenSubTab;
  label: string;
  subtitle: string;
  icon: typeof SlidersHorizontal;
}> = [
  { id: "wizard", label: "配置向导", subtitle: "调用方、封帧与运行选项", icon: SlidersHorizontal },
  { id: "nodes", label: "节点编排", subtitle: "连接参数与图元字段", icon: Network },
  { id: "code", label: "纯代码与基底", subtitle: "编辑手写逻辑与模板", icon: Code2 },
  { id: "export", label: "打包与导出", subtitle: "CMake 与源码直出", icon: PackageCheck },
];

export function CodegenView() {
  const activeSubTab = useCodegenStore((s) => s.activeSubTab);
  const setActiveSubTab = useCodegenStore((s) => s.setActiveSubTab);
  const bootstrapMetadata = useCodegenStore((s) => s.bootstrapMetadata);
  const profile = useCodegenStore((s) => s.profile);
  const blocked = useCodegenStore((s) => s.blockedProfile);
  const previewFiles = useCodegenStore((s) => s.previewFiles);
  const previewDiagnostics = useCodegenStore((s) => s.previewDiagnostics);

  const [codeJump, setCodeJump] = useState<CodeFileLocation & { nonce: number }>();
  const [focusNode, setFocusNode] = useState<{ id: string; nonce: number }>();

  useEffect(() => {
    void bootstrapMetadata();
  }, [bootstrapMetadata]);

  const previewStatus = useCodegenPreview();

  const errorCount = useMemo(
    () => previewDiagnostics.filter((d) => d.severity === "error").length,
    [previewDiagnostics],
  );
  const warnCount = useMemo(
    () => previewDiagnostics.filter((d) => d.severity === "warn").length,
    [previewDiagnostics],
  );

  if (blocked) return <ProtectedDraft />;

  const handleOpenCodeFile = (file?: CodeFileLocation) => {
    setCodeJump((prev) => file && { ...file, nonce: (prev?.nonce ?? 0) + 1 });
    setActiveSubTab("code");
  };

  const handleJumpToFlow = (flowId: string, nodeId?: string) => {
    useCodegenStore.getState().setActiveFlowId(flowId);
    setFocusNode((prev) => nodeId ? { id: nodeId, nonce: (prev?.nonce ?? 0) + 1 } : undefined);
    setActiveSubTab("nodes");
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-hidden">
      {/* 顶部子标签导航与状态条 */}
      <LiquidGlassSurface
        variant="bar"
        cornerRadius={14}
        elastic={false}
        lightweight
        className="shrink-0"
        contentClassName="px-3 py-2 flex items-center justify-between gap-3 flex-wrap"
      >
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-[var(--mk-radius-md)] bg-[var(--mk-accent-primary-tint)] text-[var(--mk-accent-primary)] flex items-center justify-center">
            <Cpu className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-semibold text-[var(--mk-text-primary)]">
              代码生成
            </div>
            <div className="text-[10px] text-[var(--mk-text-muted)]">
              {profile.mode === "mapping" ? "映射已有库" : "公开 API"} · {profile.transport.kind === "frame" ? "已有串口接收整帧" : "已有协议库接收载荷"} · {" "}
              <code className="text-[var(--mk-text-secondary)]">{profile.prefix}</code>
            </div>
          </div>
        </div>

        {/* 4 个工作流子页签 */}
        <div className="flex flex-wrap items-center gap-1 rounded-[var(--mk-radius-md)] border border-[var(--mk-border-subtle)] bg-[var(--mk-bg-panel)]/50 p-1">
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (!active) {
                    setFocusNode(undefined);
                    setCodeJump(undefined);
                    setActiveSubTab(tab.id);
                  }
                }}
                className={cn(
                  "px-2.5 py-1.5 rounded-[var(--mk-radius-sm)] text-xs transition-colors flex items-center gap-1.5",
                  active
                    ? "bg-[var(--mk-accent-primary-tint)] text-[var(--mk-accent-primary)] font-medium"
                    : "text-[var(--mk-text-secondary)] hover:text-[var(--mk-text-primary)] hover:bg-[var(--mk-bg-surface-hover)]",
                )}
                title={tab.subtitle}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                {tab.id === "export" && errorCount > 0 && (
                  <AlertCircle className="w-3 h-3 text-[var(--mk-status-error)]" />
                )}
              </button>
            );
          })}
        </div>

        {/* 实时校验概况 */}
        <div className="flex items-center gap-1.5">
          {previewStatus === "loading" && <Badge tone="accent">检查中…</Badge>}
          {previewStatus === "browser" && <Badge>浏览器预检</Badge>}
          {previewStatus === "ready" && <Badge tone="ok">配置检查通过，仍需在目标工程编译</Badge>}
          {errorCount > 0 && <Badge tone="error">{errorCount} 错误</Badge>}
          {warnCount > 0 && <Badge tone="warn">{warnCount} 警告</Badge>}
          <Badge tone="neutral">{Object.keys(previewFiles).length} 生成文件</Badge>
        </div>
      </LiquidGlassSurface>

      {/* 子页面主内容 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {activeSubTab === "wizard" && <WizardTab onOpenCodeFile={handleOpenCodeFile} />}
        {activeSubTab === "nodes" && (
          <FlowTab onOpenCodeFile={handleOpenCodeFile} focusNode={focusNode} />
        )}
        {activeSubTab === "code" && <CodeTab initialFile={codeJump} />}
        {activeSubTab === "export" && (
          <ExportTab onJumpToCode={handleOpenCodeFile} onJumpToFlow={handleJumpToFlow} />
        )}
      </div>
    </div>
  );
}

/** 不挂载编辑器和导出动作，避免读不懂的原稿被自动序列化。 */
function ProtectedDraft() {
  const diagnostic = useCodegenStore((s) => s.blockedProfile);
  const raw = useCodegenStore((s) => s.profileToml);
  const reconfigure = useCodegenStore((s) => s.reconfigure);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 text-xs text-[var(--mk-text-primary)]">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">配置原稿 · 只读</h2>
        <Badge tone="warn">{diagnostic?.code}</Badge>
        <Button className="ml-auto" onClick={() => void saveCurrentProject()}>保存工程（保留原稿）</Button>
        <Dialog>
          <DialogTrigger asChild><Button variant="danger">重新配置</Button></DialogTrigger>
          <DialogContent title="用默认公开 API 配置替换原稿？" description="原配置和节点图将从工作区移除。设计、手写文件和模板覆写保留，保存工程时才会写入磁盘。">
            <div className="flex justify-end gap-2">
              <DialogClose asChild><Button>取消</Button></DialogClose>
              <Button variant="danger" onClick={reconfigure}>确认重新配置</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
      <p role="alert" className="break-words text-[var(--mk-status-error)]">{diagnostic?.location}：{diagnostic?.message}</p>
      <pre className="min-h-0 flex-1 select-text overflow-auto rounded-md bg-[var(--mk-bg-surface)] p-4 font-mono leading-5">{raw}</pre>
    </div>
  );
}
