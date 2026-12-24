import { useLayoutEffect } from "react";
import { validateProfileLightweight } from "@/domain/codegen/profileSerializer";
import { preflightDocument } from "@/domain/protocol/preflight";
import { previewCodegenProject, validateCodegenProfile } from "@/services/codegenService";
import { isTauriRuntime } from "@/services/tauriBridge";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { useDocumentStore } from "@/stores/useDocumentStore";
import { useProjectStore } from "@/stores/useProjectStore";

/** 旧结果在绘制前失效；只有本轮 Rust 生成的文件可以用于源码导出。 */
export function useCodegenPreview() {
  const doc = useDocumentStore((s) => s.doc);
  const filePath = useProjectStore((s) => s.filePath);
  const desktop = isTauriRuntime();
  const profileToml = useCodegenStore((s) => s.profileToml);
  const codeFiles = useCodegenStore((s) => s.codeFiles);
  const libOverrides = useCodegenStore((s) => s.libOverrides);
  const blocked = useCodegenStore((s) => s.blockedProfile);
  const parsedFiles = useCodegenStore((s) => desktop ? undefined : s.parsedFiles);
  const status = useCodegenStore((s) => s.previewStatus);
  const setPreview = useCodegenStore((s) => s.setPreviewResult);

  useLayoutEffect(() => {
    const { profile } = useCodegenStore.getState();
    if (blocked) {
      setPreview("blocked", profile.prefix, {}, [blocked]);
      return;
    }
    let cancelled = false;
    setPreview("loading", profile.prefix, {}, []);
    const timer = window.setTimeout(async () => {
      try {
        if (!desktop) {
          const protocol = preflightDocument(doc).map((issue) => ({
            ...issue, location: issue.frameId ? `frame[${issue.frameId}]` : "",
          }));
          const diagnostics = validateProfileLightweight(profile, doc, parsedFiles);
          setPreview("browser", profile.prefix, {}, [...protocol, ...diagnostics]);
          return;
        }
        const mkuiName = filePath?.replace(/\\/g, "/").split("/").pop() || `${doc.name || "design"}.mkui`;
        const res = await previewCodegenProject(doc, { profileToml, codeFiles, libOverrides }, mkuiName);
        if (cancelled) return;
        if (res.diagnostics.some((d) => d.severity === "error")) {
          setPreview("blocked", res.prefix, {}, res.diagnostics);
        } else {
          setPreview("ready", res.prefix, res.files, res.diagnostics);
        }
      } catch (error) {
        if (cancelled) return;
        const diagnostics = desktop
          ? await validateCodegenProfile(profileToml, doc, codeFiles).catch(() => []) : [];
        if (!cancelled) {
          setPreview("error", profile.prefix, {}, [...diagnostics, {
            severity: "error", code: "PREVIEW_ERROR", location: "codegen/profile.toml",
            message: error instanceof Error ? error.message : String(error),
          }]);
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, desktop, filePath, profileToml, codeFiles, libOverrides, parsedFiles, blocked, setPreview]);

  return status;
}
