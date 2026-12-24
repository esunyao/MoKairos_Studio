/// <reference lib="es2024.promise" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDocumentFromTemplate } from "@/domain/templates/starterTemplates";
import * as service from "@/services/codegenService";
import { useCodegenStore } from "@/stores/useCodegenStore";
import { BUILTIN_PRESETS_FALLBACK, createDefaultProfile, parseCFileFallback } from "../profileSerializer";
import type { ParsedCodeFile } from "../types";

const state = useCodegenStore.getState;
const doc = createDocumentFromTemplate("infantry_combat", "HUD", "infantry_3");

afterEach(() => {
  vi.restoreAllMocks();
  useCodegenStore.setState(useCodegenStore.getInitialState(), true);
});

describe("代码包的编辑边界", () => {
  it("切换架构保留通道、运行选项和文件，同模式不重置接口", async () => {
    expect(state().codeFiles).toEqual({});
    const api = BUILTIN_PRESETS_FALLBACK.find((p) => p.mode === "api")!;
    const mapping = BUILTIN_PRESETS_FALLBACK.find((p) => p.mode === "mapping")!;
    await state().updateCodeFile("logic/power.c", "/* 电量 */", false);
    state().overrideBaseTemplate("layout.h.j2", "/* 自定义 */");
    state().updateProfile((p) => ({
      ...p, prefix: "car_hud", cpp_wrapper: true, custom_hooks: true, frames: ["A"],
      start_frame: "A", text_encoding: "utf16le", runtime: { min_interval_ms: 70, clear_layers_on_start: true },
      transport: { kind: "frame", max_frame: 150 },
      api: [{ name: "update", type: "float", target: "battery.bar.percent", group: "power", public: true }],
    }));
    const before = state().profile;
    state().applyPreset(api);
    expect(state().profile).toBe(before);
    state().applyPreset(mapping);
    expect(state().profile).toMatchObject({ ...before, mode: "mapping", preset: "generic-mapping", api: [] });
    state().updateProfile((p) => ({
      ...p, runtime: { ...p.runtime, robot_id: { lang: "c", expr: "read_id()" } },
      libraries: ["Board::Telemetry"], transport: { ...p.transport, write: { lang: "c", symbol: "Write" } },
      flows: { main: { nodes: [], edges: [] } },
    }));
    state().applyPreset(api);
    expect(state().profile).toMatchObject({ ...before, api: [], flows: {}, libraries: [] });
    expect(state().profileToml).not.toMatch(/read_id|Board::Telemetry|Write/);
    expect(state().codeFiles["logic/power.c"]).toBe("/* 电量 */");
    expect(state().libOverrides["layout.h.j2"]).toBe("/* 自定义 */");
  });

  it("IPC 阻断或浏览器缺少解析器时保留原稿，明确重配才替换配置", async () => {
    const original = {
      profileToml: "# keep this\nschema = 90\n",
      codeFiles: { "logic/power.c": "float read(void){return 1;}\n" },
      libOverrides: { "custom.j2": "{{ prefix }}" },
    };
    const design = structuredClone(doc);
    const diagnostic = { code: "PROFILE_UNSUPPORTED_SCHEMA", location: "schema", severity: "error", message: "版本过高" };
    vi.spyOn(service, "parseCodegenProfile").mockRejectedValueOnce(diagnostic);
    await state().loadFromArchive(original, doc);
    expect(state().blockedProfile).toEqual(diagnostic);
    state().updateProfile((p) => ({ ...p, prefix: "invalid_change" }));
    state().ensureFlowExists("test");
    state().deleteCodeFile("logic/power.c");
    state().resetBaseTemplate("custom.j2");
    expect(state().toBundle()).toEqual(original);
    expect(state().isDirty).toBe(false);
    await state().loadFromArchive(original, doc);
    expect(state().blockedProfile?.code).toBe("PROFILE_PARSER_UNAVAILABLE");
    expect(state().toBundle()).toEqual(original);
    state().reconfigure();
    expect(state().blockedProfile).toBeNull();
    expect(state().profile).toEqual(createDefaultProfile());
    expect(state().isDirty).toBe(true);
    expect(state().toBundle()).toMatchObject({ ...original, profileToml: expect.stringContaining("schema = 2") });
    expect(doc).toEqual(design);
    await state().loadFromArchive(original, doc);
    state().resetToDefault();
    expect(state().blockedProfile).toBeNull();
    expect(state().codeFiles).toEqual({});
  });

  it("保留仅有覆写的包、旧版配置注释和可编辑的未完成配置", async () => {
    const bundle = { profileToml: "", codeFiles: {}, libOverrides: { "custom.j2": "hello" } };
    await state().loadFromArchive(bundle, doc);
    expect(state().toBundle()).toEqual(bundle);
    const old = { ...bundle, profileToml: "# original\nschema = 1\nmode = 'mapping'\n" };
    vi.spyOn(service, "parseCodegenProfile").mockResolvedValueOnce({ ...createDefaultProfile(), schema: 1, mode: "mapping" });
    await state().loadFromArchive(old, doc);
    expect(state().blockedProfile).toBeNull();
    expect(state().profileToml).toBe(old.profileToml);
    state().updateProfile((p) => ({ ...p, prefix: "car_hud" }));
    expect(state().profileToml).toContain("schema = 2");
    expect(state().profileToml).toContain('prefix = "car_hud"');
    expect(state().isDirty).toBe(true);
  });

  it("旧工程、旧内容、旧前缀和已删除文件的延迟结果不会覆盖新目录", async () => {
    const path = "logic/power.c";
    const source = "float current(float gain){return gain;}";
    const old = parseCFileFallback(path, "float old(void){return 1;}", "mk_hud");
    for (const change of ["project", "content", "prefix", "delete"]) {
      state().resetToDefault();
      const { promise, resolve: publish } = Promise.withResolvers<ParsedCodeFile>();
      vi.spyOn(service, "parseCodegenFile").mockReturnValueOnce(promise);
      const pending = state().updateCodeFile(path, source);
      if (change === "project") {
        await state().loadFromArchive({ profileToml: "", libOverrides: {}, codeFiles: { [path]: source } }, doc);
      } else if (change === "content") {
        await state().updateCodeFile(path, source + "\n");
      } else if (change === "prefix") {
        state().updateProfile((p) => ({ ...p, prefix: "car_hud" }));
      } else {
        state().deleteCodeFile(path);
      }
      publish(old);
      await pending;
      if (change === "delete") expect(state().parsedFiles[path]).toBeUndefined();
      else expect(state().parsedFiles[path].functions[0].name).toBe("current");
    }
  });

  it("解析失败清除过期签名但不丢草稿，异步保存完成不能清掉后续编辑", async () => {
    const path = "logic/power.c";
    await state().updateCodeFile(path, "float old(void){return 1;}");
    const saved = state().toBundle();
    vi.spyOn(service, "parseCodegenFile").mockRejectedValueOnce(new Error("解析中断"));
    await state().updateCodeFile(path, "// 新草稿");
    state().markSaved(saved);
    expect(state().parsedFiles[path].functions).toEqual([]);
    expect(state().parsedFiles[path].diagnostics[0].message).toContain("解析中断");
    expect(state().toBundle().codeFiles[path]).toBe("// 新草稿");
    expect(state().isDirty).toBe(true);
    await state().updateCodeFile(path, "float fixed(void){return 1;}");
    expect(state().parsedFiles[path].functions[0].name).toBe("fixed");
  });
});
