import { create } from "zustand";
import type { MkuiDocument } from "@/domain/protocol/types";
import {
  createDefaultProfile,
  DEFAULT_GENERIC_C_TOML,
  reconcileCodeSignatures,
  serializeProfileToToml,
} from "@/domain/codegen/profileSerializer";
import type {
  CodegenBundle,
  CodegenDiagnostic,
  CodegenPresetInfo,
  CodegenProfile,
  FlowGraph,
  ParsedCodeFile,
} from "@/domain/codegen/types";
import {
  loadBuiltinBaseLib,
  loadCodegenPresets,
  parseCodegenFile,
  parseCodegenProfile,
} from "@/services/codegenService";

/**
 * 代码生成工作台状态切片（与当前工程生命周期绑定，同步打包入 .mkui codegen/*）
 */

export type CodegenSubTab = "wizard" | "nodes" | "code" | "export";

interface CodegenState {
  activeSubTab: CodegenSubTab;
  activeFlowId: string;
  profile: CodegenProfile;
  profileToml: string;
  blockedProfile: CodegenDiagnostic | null;
  projectRevision: number;
  reconfigure: () => void;
  codeFiles: Record<string, string>;
  libOverrides: Record<string, string>;
  parsedFiles: Record<string, ParsedCodeFile>;
  builtinPresets: CodegenPresetInfo[];
  builtinBaseTemplates: Record<string, string>;
  previewPrefix: string;
  previewStatus: "idle" | "loading" | "blocked" | "error" | "browser" | "ready";
  previewFiles: Record<string, string>;
  previewDiagnostics: CodegenDiagnostic[];
  isDirty: boolean;

  setActiveSubTab: (tab: CodegenSubTab) => void;
  setActiveFlowId: (flowId: string) => void;
  bootstrapMetadata: () => Promise<void>;
  resetToDefault: () => void;
  loadFromArchive: (bundle: CodegenBundle | null | undefined, document: MkuiDocument) => Promise<void>;
  toBundle: () => CodegenBundle;
  applyPreset: (preset: CodegenPresetInfo) => void;
  updateProfile: (updater: (prev: CodegenProfile) => CodegenProfile) => void;
  updateFlowGraph: (flowId: string, graph: FlowGraph) => void;
  mutateFlowGraph: (flowId: string, updater: (prev: FlowGraph) => FlowGraph) => void;
  ensureFlowExists: (flowId: string) => void;
  deleteFlowGraph: (flowId: string) => void;
  updateCodeFile: (path: string, content: string, syncAst?: boolean) => Promise<void>;
  refreshCodeFile: (path: string) => Promise<void>;
  deleteCodeFile: (path: string) => void;
  overrideBaseTemplate: (name: string, content: string) => void;
  resetBaseTemplate: (name: string) => void;
  setPreviewResult: (status: CodegenState["previewStatus"], prefix: string, files: Record<string, string>, diagnostics: CodegenDiagnostic[]) => void;
  markSaved: (saved: CodegenBundle) => void;
}

/** 一次事务同时更新可编辑态、归档原文和未保存标记。 */
function editedProfile(next: CodegenProfile) {
  const profile = next.schema === 2 ? next : { ...next, schema: 2 };
  return { profile, profileToml: serializeProfileToToml(profile), isDirty: true };
}

// 同一文件多次解析可以并发完成，只有最后一次请求有权提交。
const parsing = new Map<string, symbol>();

export const useCodegenStore = create<CodegenState>((set, get) => ({
  activeSubTab: "wizard",
  activeFlowId: "main",
  profile: createDefaultProfile(),
  profileToml: DEFAULT_GENERIC_C_TOML,
  blockedProfile: null,
  projectRevision: 0,
  codeFiles: {},
  libOverrides: {},
  parsedFiles: {},
  builtinPresets: [],
  builtinBaseTemplates: {},
  previewPrefix: "mk_hud",
  previewStatus: "idle",
  previewFiles: {},
  previewDiagnostics: [],
  isDirty: false,

  setActiveSubTab: (tab) => set({ activeSubTab: tab }),
  setActiveFlowId: (flowId) => set({ activeFlowId: flowId }),

  bootstrapMetadata: async () => {
    const { projectRevision, builtinPresets, builtinBaseTemplates } = get();
    const [presets, baseTemplates] = await Promise.all([
      builtinPresets.length ? builtinPresets : loadCodegenPresets().catch(() => []),
      Object.keys(builtinBaseTemplates).length ? builtinBaseTemplates : loadBuiltinBaseLib().catch(() => ({})),
    ]);
    if (projectRevision !== get().projectRevision || get().blockedProfile) return;
    set({ builtinPresets: presets, builtinBaseTemplates: baseTemplates });
    const { codeFiles, parsedFiles, refreshCodeFile } = get();
    await Promise.all(Object.keys(codeFiles)
      .filter((p) => !parsedFiles[p] && !parsing.has(p))
      .map(refreshCodeFile));
  },

  resetToDefault: () => {
    parsing.clear();
    set({
      ...useCodegenStore.getInitialState(),
      projectRevision: get().projectRevision + 1,
      builtinPresets: get().builtinPresets,
      builtinBaseTemplates: get().builtinBaseTemplates,
    });
  },

  loadFromArchive: async (bundle, document) => {
    get().resetToDefault();
    if (!bundle) return;
    const { projectRevision } = get();
    const { profileToml, codeFiles, libOverrides } = bundle;
    // 原稿先入库。解析失败、浏览器没有 Rust 或换工程时均不得用默认配置重写它。
    set({ profileToml, codeFiles, libOverrides });
    if (profileToml.trim()) {
      const location = "codegen/profile.toml";
      let profile: CodegenProfile | null = null;
      let blockedProfile: CodegenDiagnostic | null = null;
      try {
        profile = await parseCodegenProfile(profileToml, document, codeFiles);
        if (!profile) {
          blockedProfile = {
            severity: "error", code: "PROFILE_PARSER_UNAVAILABLE", location,
            message: "浏览器无法解析已有配置。请用桌面端打开以继续编辑，或明确重新配置。",
          };
        }
      } catch (error) {
        blockedProfile = error && typeof error === "object" && "code" in error && "message" in error
          ? error as CodegenDiagnostic
          : { severity: "error", code: "PROFILE_PARSE_ERROR", location, message: String(error) };
      }
      if (get().projectRevision !== projectRevision) return;
      if (blockedProfile) {
        set({ blockedProfile, previewStatus: "blocked", previewDiagnostics: [blockedProfile] });
        return;
      }
      if (profile) set({ profile, activeFlowId: Object.keys(profile.flows)[0] ?? "main" });
    }
    await Promise.all(Object.keys(codeFiles).map(get().refreshCodeFile));
  },

  reconfigure: () => {
    if (!get().blockedProfile) return;
    set({
      ...editedProfile(createDefaultProfile()), blockedProfile: null,
      activeFlowId: "main", activeSubTab: "wizard", parsedFiles: {},
      previewStatus: "idle", previewFiles: {}, previewDiagnostics: [],
    });
    void Promise.all(Object.keys(get().codeFiles).map(get().refreshCodeFile));
  },

  toBundle: () => {
    const s = get();
    return {
      profileToml: s.profileToml,
      codeFiles: s.codeFiles,
      libOverrides: s.libOverrides,
    };
  },

  applyPreset: (preset) => {
    if (get().blockedProfile || get().profile.mode === preset.mode) return;
    // 向导确认后仅清除依赖宿主架构的声明，不覆盖布局、节流、通道与手写文件。
    get().updateProfile((p) => ({
      ...p,
      mode: preset.mode,
      preset: preset.id,
      symbols: [], libraries: [], api: [], bind: [], flows: {},
      runtime: {
        min_interval_ms: p.runtime.min_interval_ms,
        clear_layers_on_start: p.runtime.clear_layers_on_start,
      },
      transport: {
        kind: p.transport.kind,
        max_frame: p.transport.max_frame,
        crc8: "builtin", crc16: "builtin", seq: "own",
      },
    }));
    set({ activeFlowId: "main" });
  },

  updateProfile: (updater) => {
    if (get().blockedProfile) return;
    const prev = get().profile;
    const next = updater(prev);
    if (next === prev) return;
    set(editedProfile(next));
    if (next.prefix !== prev.prefix) {
      void Promise.all(Object.keys(get().codeFiles).map(get().refreshCodeFile));
    }
  },

  ensureFlowExists: (flowId) => {
    if (get().blockedProfile) return;
    const { profile } = get();
    set(profile.flows[flowId]
      ? { activeFlowId: flowId }
      : { ...editedProfile({ ...profile, flows: { ...profile.flows, [flowId]: { nodes: [], edges: [] } } }), activeFlowId: flowId });
  },

  deleteFlowGraph: (flowId) => {
    if (get().blockedProfile) return;
    const { profile, activeFlowId } = get();
    if (!profile.flows[flowId]) return;
    const flows = { ...profile.flows };
    delete flows[flowId];
    set({
      ...editedProfile({ ...profile, flows }),
      activeFlowId: activeFlowId === flowId ? Object.keys(flows)[0] ?? "main" : activeFlowId,
    });
  },

  updateFlowGraph: (flowId, graph) => get().mutateFlowGraph(flowId, () => graph),

  mutateFlowGraph: (flowId, updater) => {
    get().updateProfile((profile) => {
      const prev = profile.flows[flowId] ?? { nodes: [], edges: [] };
      const graph = updater(prev);
      return graph === prev ? profile : { ...profile, flows: { ...profile.flows, [flowId]: graph } };
    });
  },

  updateCodeFile: async (path, content, syncAst = true) => {
    const { blockedProfile, codeFiles } = get();
    if (blockedProfile) return;
    if (codeFiles[path] !== content) {
      parsing.delete(path);
      set({ codeFiles: { ...codeFiles, [path]: content }, isDirty: true });
    }
    if (syncAst) await get().refreshCodeFile(path);
  },

  refreshCodeFile: async (path) => {
    const { codeFiles, projectRevision, profile: { prefix }, blockedProfile } = get();
    const content = codeFiles[path];
    if (blockedProfile || content === undefined) return;
    const request = Symbol();
    parsing.set(path, request);
    let result: ParsedCodeFile;
    try {
      result = await parseCodegenFile(path, content, prefix);
    } catch (error) {
      result = {
        path, functions: [], blocks: [],
        diagnostics: [{ severity: "error", code: "CODEFILE_PARSE_ERROR", location: path, file: path, message: String(error) }],
      };
    }
    if (parsing.get(path) !== request) return;
    parsing.delete(path);
    const s = get();
    if (s.projectRevision !== projectRevision || s.codeFiles[path] !== content || s.profile.prefix !== prefix || s.blockedProfile) return;
    const parsedFiles = { ...s.parsedFiles, [path]: result };
    const profile = s.parsedFiles[path] && !result.diagnostics.some((d) => d.severity === "error")
      ? reconcileCodeSignatures(s.profile, s.parsedFiles, parsedFiles) : s.profile;
    set(profile === s.profile ? { parsedFiles } : { parsedFiles, ...editedProfile(profile) });
  },

  deleteCodeFile: (path) => {
    const s = get();
    if (s.blockedProfile || !(path in s.codeFiles)) return;
    parsing.delete(path);
    const codeFiles = { ...s.codeFiles };
    const parsedFiles = { ...s.parsedFiles };
    delete codeFiles[path];
    delete parsedFiles[path];
    const profile = reconcileCodeSignatures(s.profile, s.parsedFiles, parsedFiles);
    set({ codeFiles, parsedFiles, isDirty: true, ...(profile === s.profile ? {} : editedProfile(profile)) });
  },

  overrideBaseTemplate: (name, content) => {
    if (get().blockedProfile || get().libOverrides[name] === content) return;
    set((s) => ({
      libOverrides: { ...s.libOverrides, [name]: content },
      isDirty: true,
    }));
  },

  resetBaseTemplate: (name) => {
    if (get().blockedProfile) return;
    set((s) => {
      const next = { ...s.libOverrides };
      delete next[name];
      return { libOverrides: next, isDirty: true };
    });
  },

  setPreviewResult: (previewStatus, previewPrefix, previewFiles, previewDiagnostics) =>
    set({ previewStatus, previewPrefix, previewFiles, previewDiagnostics }),

  markSaved: (saved) => {
    const s = get();
    if (saved.profileToml === s.profileToml && saved.codeFiles === s.codeFiles && saved.libOverrides === s.libOverrides) {
      set({ isDirty: false });
    }
  },
}));
