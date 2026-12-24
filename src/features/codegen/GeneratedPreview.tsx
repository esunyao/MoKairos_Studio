import { useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Controls";
import { Badge } from "@/components/ui/Primitives";
import { toast } from "@/components/ui/toast";
import { MonacoCodeEditor } from "./MonacoCodeEditor";

export const previewMessages = {
  idle: "等待生成预览。",
  loading: "正在生成当前工程的源码…",
  blocked: "生成已阻断，请先修复诊断中的错误。",
  error: "生成失败，请查看诊断。",
  browser: "浏览器仅检查配置，请在桌面端预览或导出源码。",
  ready: "本次生成没有返回文件。",
};

export function codeLanguage(path: string) {
  return /\.(?:cpp|hpp)(?:\.j2)?$/i.test(path) ? "cpp" : "c";
}

export function GeneratedPreview({ path, content, status, line, jumpNonce }: {
  path?: string;
  content?: string;
  status: keyof typeof previewMessages;
  line?: number;
  jumpNonce?: number;
}) {
  const [wrap, setWrap] = useState(true);
  if (status !== "ready" || content === undefined || !path) {
    return <p role="status" className="m-auto p-4 text-center text-xs text-[var(--mk-text-muted)]">{previewMessages[status]}</p>;
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--mk-border-subtle)] px-3 py-1.5 text-xs text-[var(--mk-text-primary)]">
        <code className="min-w-0 flex-1 basis-36 break-all">generated/{path}</code>
        <Badge tone="neutral">只读</Badge>
        <label className="flex items-center gap-1.5 text-[11px]">
          软换行 <Switch aria-label="软换行" checked={wrap} onCheckedChange={setWrap} />
        </label>
        <Button variant="ghost" size="xs" onClick={async () => {
          try {
            await navigator.clipboard.writeText(content);
            toast.success("已复制生成文件原文");
          } catch {
            toast.error("无法访问剪贴板，请在编辑器内选中并复制");
          }
        }}><Copy className="size-3" />复制原文</Button>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <MonacoCodeEditor key={path} value={content} language={codeLanguage(path)} readOnly
          wordWrap={wrap ? "on" : "off"} jumpLine={line} jumpNonce={jumpNonce} />
      </div>
    </div>
  );
}
