import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderTree, Lock } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import type { CodeFileLocation, CodegenDiagnostic, ParsedCodeFile } from "@/domain/codegen/types";

const templateFolders: Record<string, string[]> = {
  公开接口: ["public_header.h.j2", "cpp_wrapper.hpp.j2"],
  布局与运行时: ["layout.h.j2", "layout.c.j2", "runtime.c.j2"],
  调用与适配: ["gen.c.j2", "bind.cpp.j2"],
  业务钩子: ["custom_scaffold.c.j2"],
};

type Group = CodeFileLocation["group"];
const labels = { code: "手写源码", lib: "基底模板", preview: "生成预览 · 只读" };

class Directory {
  readonly folders = new Map<string, Directory>();
  readonly files: string[] = [];
}

function folderNames(group: Group, path: string) {
  const names = path.split("/").slice(0, -1);
  if (group === "lib") {
    names.unshift(Object.keys(templateFolders).find((name) => templateFolders[name].includes(path)) ?? "其他覆写");
  }
  return names;
}

function buildTree(group: Group, paths: string[]) {
  const root = new Directory();
  for (const path of paths) {
    let folder = root;
    for (const name of folderNames(group, path)) {
      let child = folder.folders.get(name);
      if (!child) {
        child = new Directory();
        folder.folders.set(name, child);
      }
      folder = child;
    }
    folder.files.push(path);
  }
  return root;
}

export function diagnosticFile(diag: CodegenDiagnostic): CodeFileLocation | undefined {
  const name = diag.file ?? (diag.location.startsWith("codegen/") ? diag.location : undefined);
  if (!name || name === "codegen/profile.toml") return;
  const { line } = diag;
  if (name.startsWith("codegen/lib/")) return { group: "lib", path: name.slice(12), line };
  if (name.startsWith("generated/")) return { group: "preview", path: name.slice(10), line };
  if (name.startsWith("codegen/code/")) return { group: "code", path: name.slice(13), line };
  if (diag.file) return { group: "code", path: diag.file, line };
}

interface TreeProps {
  group: Group;
  paths: string[];
  selected?: CodeFileLocation;
  onSelect: (file: CodeFileLocation) => void;
  overrides?: Record<string, string>;
  parsedFiles?: Record<string, ParsedCodeFile>;
  diagnostics?: CodegenDiagnostic[];
  children?: ReactNode;
  empty?: string;
}

export function CodeFileTree({ group, paths, selected, onSelect, overrides, parsedFiles, diagnostics, children, empty }: TreeProps) {
  const tree = useMemo(() => buildTree(group, paths), [group, paths]);
  const activePath = selected?.group === group ? selected.path : undefined;
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  useEffect(() => {
    if (!activePath) return;
    setCollapsed((previous) => {
      if (!previous.size) return previous;
      const next = new Set(previous);
      let key: string = group;
      next.delete(key);
      for (const name of folderNames(group, activePath)) {
        key += `/${name}`;
        next.delete(key);
      }
      return next;
    });
  }, [activePath, group]);

  const problems = useMemo(() => {
    const byPath = new Map<string, CodegenDiagnostic[]>();
    for (const diag of diagnostics ?? []) {
      const file = diagnosticFile(diag);
      if (file?.group !== group) continue;
      if (!byPath.has(file.path)) byPath.set(file.path, []);
      byPath.get(file.path)?.push(diag);
    }
    return byPath;
  }, [diagnostics, group]);

  function renderFile(path: string) {
    const active = activePath === path;
    const file = parsedFiles?.[path];
    const overridden = overrides?.[path] !== undefined;
    const issues = problems.get(path) ?? file?.diagnostics;
    return (
      <div key={path}>
        <button
          type="button" title={path} aria-current={active ? "true" : undefined}
          onClick={() => onSelect({ group, path })}
          className={cn("flex w-full items-center gap-1.5 rounded-[var(--mk-radius-sm)] px-1.5 py-1 text-left font-mono text-[11px]",
            active ? "bg-[var(--mk-accent-primary-tint)] text-[var(--mk-accent-primary)]" : "hover:bg-[var(--mk-bg-surface-hover)]")}
        >
          {group !== "code" && !overridden ? <Lock className="size-3 shrink-0" /> : <FileCode2 className="size-3 shrink-0" />}
          <span className="truncate">{path.split("/").pop()}</span>
          {overridden && <span className="ml-auto shrink-0 text-[var(--mk-status-warn)]">覆写</span>}
        </button>
        {file?.functions.map((fn) => (
          <button type="button" key={fn.startByte} title={fn.unsupportedReason ?? `${file.path}:${fn.startLine}`}
            onClick={() => onSelect({ group, path: file.path, line: fn.startLine })}
            className="flex w-full items-center gap-1 py-0.5 pl-6 text-[11px] hover:text-[var(--mk-accent-primary)]">
            <span className="truncate font-mono">{fn.name}()</span>
            <span className="ml-auto shrink-0 text-[var(--mk-text-muted)]">{fn.wireable ? `:${fn.startLine}` : "不可接线"}</span>
          </button>
        ))}
        {issues?.map((issue, i) => (
          <button key={i} type="button" title={issue.message} onClick={() => onSelect({ group, path, line: issue.line })}
            className={cn("block w-full truncate pl-6 text-left text-[11px] hover:underline", issue.severity === "error" ? "text-[var(--mk-status-error)]" : "text-[var(--mk-status-warn)]")}>
            {issue.line ? `:${issue.line} ` : ""}{issue.message}
          </button>
        ))}
      </div>
    );
  }

  function renderDirectory(dir: Directory, key: string, label: string): ReactNode {
    const open = !collapsed.has(key);
    const Arrow = open ? ChevronDown : ChevronRight;
    return (
      <div key={key}>
        <button type="button" aria-expanded={open} className={cn("flex w-full items-center gap-1 py-1 text-left hover:text-[var(--mk-accent-primary)]", key === group && "font-semibold text-[var(--mk-text-primary)]")}
          onClick={() => setCollapsed((previous) => {
            const next = new Set(previous);
            if (open) next.add(key); else next.delete(key);
            return next;
          })}>
          <Arrow className="size-3 shrink-0" /><Folder className="size-3 shrink-0" /><span className="truncate">{label}</span>
        </button>
        {open && <div className="pl-2">
          {key === group && children}
          {Array.from(dir.folders.keys()).sort().map((name) => renderDirectory(dir.folders.get(name)!, `${key}/${name}`, name))}
          {dir.files.map(renderFile)}
          {key === group && !paths.length && empty && <p className="p-1 text-[11px] leading-relaxed text-[var(--mk-text-muted)]">{empty}</p>}
        </div>}
      </div>
    );
  }
  return <section className="text-xs text-[var(--mk-text-secondary)]">{renderDirectory(tree, group, labels[group])}</section>;
}

export function FileSidebar({ children, label = "文件目录", wide = false }: { children: ReactNode; label?: string; wide?: boolean }) {
  const media = useMemo(() => window.matchMedia(wide ? "(min-width: 1024px)" : "(min-width: 1200px)"), [wide]);
  const [open, setOpen] = useState(media.matches);
  useEffect(() => {
    const resize = () => setOpen(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, [media]);
  return (
    <aside className={cn("flex min-h-0 shrink-0 flex-col border-r border-[var(--mk-border-subtle)] bg-[var(--mk-bg-panel)]", open ? (wide ? "w-[min(18rem,55vw)]" : "w-[min(14rem,45vw)]") : "w-9")}>
      <Button variant="ghost" size="sm" className="m-1 shrink-0 justify-start px-1.5" title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <FolderTree className="size-4 shrink-0" />{open && label}
      </Button>
      <div hidden={!open} className="min-h-0 space-y-3 overflow-y-auto px-2 pb-3">{children}</div>
    </aside>
  );
}
