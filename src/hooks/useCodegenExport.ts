import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "@/components/ui/toast";
import { exportCmakeModule, exportGeneratedSources } from "@/services/codegenService";
import { saveCurrentProject } from "@/services/projectActions";
import { isTauriRuntime } from "@/services/tauriBridge";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { useDocumentStore } from "@/stores/useDocumentStore";
import { useProjectStore } from "@/stores/useProjectStore";

function currentMkuiName() {
  const filePath = useProjectStore.getState().filePath;
  return filePath?.replace(/\\/g, "/").split("/").pop() || `${useDocumentStore.getState().doc.name || "design"}.mkui`;
}

function canExport() {
  const state = useCodegenStore.getState();
  return !state.blockedProfile && state.previewStatus === "ready" &&
    Object.keys(state.previewFiles).length > 0 && !state.previewDiagnostics.some((d) => d.severity === "error");
}

export function useCodegenExport() {
  const [busy, setBusy] = useState(false);
  const [lastCmakeSnippet, setLastCmakeSnippet] = useState<string>("");
  const [lastCmakePath, setLastCmakePath] = useState<string>("");
  const [lastSourcesDir, setLastSourcesDir] = useState<string>("");
  const [lastCustomPath, setLastCustomPath] = useState<string>();
  const libraryKey = useCodegenStore((s) => JSON.stringify([s.profile.prefix, ...s.profile.libraries]));
  const projectPath = useProjectStore((s) => s.filePath);
  const projectName = useDocumentStore((s) => s.doc.name);
  useEffect(() => {
    setLastCmakeSnippet("");
    setLastCmakePath("");
  }, [libraryKey, projectPath, projectName]);

  const handleSaveMkui = async () => {
    setBusy(true);
    try {
      await saveCurrentProject(false);
    } finally {
      setBusy(false);
    }
  };

  const handleExportCmake = async () => {
    if (!isTauriRuntime()) {
      toast.warn("请在 Tauri 桌面端导出本地 MoKairosUI.cmake 文件");
      return;
    }
    if (!canExport()) return;
    setBusy(true);
    try {
      const dir = await open({
        directory: true,
        multiple: false,
        title: "选择导出 MoKairosUI.cmake 的目录（通常为整车工程 cmake/）",
      });
      if (typeof dir !== "string" || !dir || !canExport()) return;
      const profile = useCodegenStore.getState().profile;
      const { prefix, libraries } = profile;
      const mkuiName = currentMkuiName();
      const res = await exportCmakeModule({
        targetDir: dir,
        mkuiFileName: `ui/${mkuiName}`,
        prefix,
        libraries,
      });
      if (useCodegenStore.getState().profile !== profile || currentMkuiName() !== mkuiName) return;
      setLastCmakePath(res.cmakePath);
      setLastCmakeSnippet(res.snippet);
      toast.success("已导出 MoKairosUI.cmake", { description: res.cmakePath });
    } catch (err) {
      toast.error("导出 MoKairosUI.cmake 失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExportSources = async (includeCustomScaffold: boolean) => {
    if (!isTauriRuntime()) {
      toast.warn("请在 Tauri 桌面端导出 C/C++ 源码目录");
      return;
    }
    if (!canExport()) return;
    setBusy(true);
    try {
      const dir = await open({
        directory: true,
        multiple: false,
        title: "选择导出根目录（将同步并清理其下的 generated/）",
      });
      if (typeof dir !== "string" || !dir || !canExport()) return;
      const doc = useDocumentStore.getState().doc;
      const bundle = useCodegenStore.getState().toBundle();
      const mkuiName = currentMkuiName();
      const res = await exportGeneratedSources({
        document: doc,
        codegen: bundle,
        targetDir: dir,
        includeCustomScaffold,
        mkuiName,
      });
      const output = `${res.targetDir.replace(/[\\/]+$/, "")}/generated/`;
      setLastSourcesDir(output);
      setLastCustomPath(res.customScaffoldPath);
      toast.success(`已导出 ${res.writtenFiles.length} 个 UI 源码文件`, { description: output });
    } catch (err) {
      toast.error("导出源码失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    lastCmakeSnippet,
    lastCmakePath,
    lastSourcesDir,
    lastCustomPath,
    handleSaveMkui,
    handleExportCmake,
    handleExportSources,
  };
}
