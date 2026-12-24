import { useCallback, useEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { useCodegenStore } from "@/stores/useCodegenStore";

/** 编辑立即写入工程内存；只有重新解析函数目录需要防抖。 */
export function useCodefileSync(path?: string) {
  const timer = useRef<number | undefined>(undefined);
  const refresh = useCallback(async (explicit = false) => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (!path) return;
    const { codeFiles, refreshCodeFile } = useCodegenStore.getState();
    const content = codeFiles[path];
    if (content === undefined) return;
    try {
      await refreshCodeFile(path);
      const state = useCodegenStore.getState();
      const parsed = state.parsedFiles[path];
      if (!explicit || state.codeFiles[path] !== content || !parsed) return;
      toast.success(`已同步 code/${path} 到工程`, {
        description: `可接线函数 ${parsed.functions.filter((f) => f.wireable).length} 个。保存工程包后写入磁盘。`,
      });
    } catch (err) {
      toast.error(`无法解析 code/${path}`, {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  }, [path]);

  useEffect(() => () => {
    if (timer.current !== undefined) void refresh();
  }, [refresh]);

  function edit(content: string) {
    if (!path) return;
    void useCodegenStore.getState().updateCodeFile(path, content, false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void refresh(), 250);
  }

  return { edit, saveAndSync: () => void refresh(true) };
}
