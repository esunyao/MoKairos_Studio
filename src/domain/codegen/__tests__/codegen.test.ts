import { describe, expect, it } from "vitest";
import { EdgeChangeset, NodeChangeset, type Edge, type Node } from "@xyflow/react";
import {
  applyFlowEdgeChangeset,
  applyFlowNodeChangeset,
  flowNodeRuntimeKey,
} from "../flowCanvasState";
import { getNodePorts, indexCodeFunctions, replaceFlowNode, setInputSource, validateFlowEdgeCandidate } from "../nodeRegistry";
import {
  BUILTIN_PRESETS_FALLBACK,
  createDefaultProfile,
  deleteProfileSymbol,
  isValidCallSource,
  parseCFileFallback,
  reconcileCodeSignatures,
  serializeProfileToToml,
  sliceUtf8Bytes,
  updateProfileSymbol,
  validateCodePath,
  validateProfileLightweight,
} from "../profileSerializer";
import { collectGraphicTargetOptions, type CallArg, type CodegenProfile, type FlowGraph, type SymbolDecl } from "../types";
import { createDocumentFromTemplate } from "@/domain/templates/starterTemplates";

const file = "logic/power.c";
const source = "// 电量换算\nfloat scaled(float raw, float gain, float offset) { return raw * gain + offset; }";

function businessGraph() {
  const doc = createDocumentFromTemplate("infantry_combat", "unit_test", "infantry_3");
  const target = collectGraphicTargetOptions(doc).find((o) => o.valueType === "float")!;
  const { frameId, graphicId, field } = target;
  const parsed = { [file]: parseCFileFallback(file, source, "mk_hud") };
  const opts = {
    codeFunctions: indexCodeFunctions(parsed),
    targetTypes: { [JSON.stringify([frameId, graphicId, field])]: target.valueType },
  };
  const graph: FlowGraph = {
    nodes: [
      { id: "api", kind: "api_entry", params: {
        name: "update_battery", group: "电量", args: ["pct", "gain", "offset"].map((name) => ({ name, type: "float" })),
      } },
      { id: "fn", kind: "code_fn", ref: "scaled", params: { file } },
      { id: "bar", kind: "graphic_sink", ref: target.target, params: { frameId, graphicId, field } },
      { id: "bias", kind: "const", params: { type: "int32", value: 1 } },
    ],
    edges: [{ from: "fn.out", to: "bar.in" }],
  };
  let wired = setInputSource(graph, "fn.offset", "api.offset", opts);
  wired = setInputSource(wired, "fn.raw", "api.pct", opts);
  wired = setInputSource(wired, "fn.gain", "api.gain", opts);
  const profile = createDefaultProfile();
  profile.flows.main = wired;
  return { doc, parsed, opts, profile, graph: wired, target };
}

function mapping(): CodegenProfile {
  const profile = createDefaultProfile();
  profile.mode = "mapping";
  profile.preset = "generic-mapping";
  profile.runtime.robot_id = { lang: "cpp", expr: "::board.robot_id" };
  profile.transport.send = {
    lang: "cpp", include: "vehicle_ui.hpp", call: {
      callee: "::link->Transmit",
      args: [
        { name: "cmd", type: "uint16_t", source: "cmd_id" },
        { name: "payload", type: "const void*", source: "data" },
        { name: "length", type: "size_t", source: "len" },
      ],
      result: "payload_plus_9",
    },
  };
  return profile;
}

describe("codegen profile & graph helpers", () => {
  it("keeps mapping unconfigured without introducing host bindings into public API", () => {
    expect(BUILTIN_PRESETS_FALLBACK.map((p) => p.id)).toEqual(["generic-c", "generic-mapping"]);
    const [api, host] = BUILTIN_PRESETS_FALLBACK;
    expect(validateProfileLightweight(api.profile)).toEqual([]);
    expect(validateProfileLightweight(host.profile).map((d) => d.code)).toEqual(["PROFILE_MISSING_SEND", "PROFILE_MISSING_ROBOT_ID"]);
    for (const profile of [createDefaultProfile(), mapping()]) {
      profile.transport = { kind: "frame", max_frame: 119 };
      expect(validateProfileLightweight(profile).some((d) => d.code === "PROFILE_MAX_FRAME_TOO_SMALL")).toBe(true);
    }
  });

  it("writes ordered v2 calls, escaped literals, library names and graph identity deterministically", () => {
    const profile = mapping();
    profile.schema = 1;
    profile.libraries = ["Board::Telemetry", "vendor-ui", "Board::Telemetry"];
    profile.transport.send!.call!.args.unshift({ name: "label", type: "text", source: 'literal:电量"\n\\' });
    profile.symbols = [{ id: "cap_pct", label: "电容比例", type: "float", ref: { symbol: "g_cap_pct", lang: "c" } }];
    const toml = serializeProfileToToml(profile);
    expect(serializeProfileToToml(profile)).toBe(toml);
    expect(toml).toContain("schema = 2");
    expect(toml).toContain('libraries = ["Board::Telemetry", "vendor-ui"]');
    expect(toml).toContain('symbol = "g_cap_pct"');
    expect(toml).toContain('callee = "::link->Transmit"');
    expect(toml).toContain(String.raw`source = "literal:电量\"\n\\"`);
    expect(toml).toMatch(/source = "cmd_id".*source = "data".*source = "len".*result = "payload_plus_9"/);
    const api = serializeProfileToToml(businessGraph().profile);
    expect(api).toContain('file = "logic/power.c"');
    expect(api).toContain('from = "api.pct", to = "fn.raw"');
    expect(api).toContain('frameId = "');
  });

  it("diagnoses bad host signatures by slot and argument, including missing sources and locks", () => {
    const profile = mapping();
    expect(validateProfileLightweight(profile)).toEqual([]);
    const call = profile.transport.send!.call!;
    call.args[2].source = undefined;
    call.args[1].type = "uint8_t*";
    call.args[1].name = "cmd";
    profile.runtime.lock = { lang: "c", call: { callee: "Lock", args: [] } };
    profile.transport.send_ok = "{ret} == {len}";
    profile.libraries.push("Board::bad;target");
    const failures = validateProfileLightweight(profile);
    expect(failures).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "PROFILE_INVALID_CALL", location: "transport.send.call.args[2].source", message: expect.stringContaining("length") }),
      expect.objectContaining({ code: "PROFILE_INVALID_CALL", location: "transport.send.call.args[1].source" }),
      expect.objectContaining({ code: "PROFILE_NAME_CONFLICT", location: "transport.send.call.args[1]" }),
      expect.objectContaining({ code: "PROFILE_INVALID_CALL", location: "runtime.lock" }),
      expect.objectContaining({ code: "PROFILE_INVALID_CALL", location: "transport.send_ok" }),
      expect.objectContaining({ code: "PROFILE_INVALID_LIBRARY" }),
    ]));
    expect(serializeProfileToToml(profile)).toContain('{ name = "length", type = "size_t" }');
  });

  it("distinguishes mutable CRC buffers, borrowed pointers, signed values and finite literals", () => {
    const check = (slot: string, type: CallArg["type"], source: string) =>
      isValidCallSource(slot, { name: "arg", type, source }, "c", []);
    expect(check("write", "const uint8_t*", "buf")).toBe(true);
    expect(check("crc16", "const uint8_t*", "buf")).toBe(false);
    expect(check("crc16", "uint8_t*", "buf")).toBe(true);
    expect(check("robot_id", "uint32_t", "len")).toBe(false);
    expect(check("write", "void*", "context:driver->opaque")).toBe(true);
    expect(check("write", "void*", "context:::board::ctx")).toBe(false);
    expect(check("write", "const void*", "null")).toBe(false);
    expect(check("write", "void*", "null")).toBe(true);
    expect(check("send", "int32", "literal:-2147483648")).toBe(true);
    expect(check("send", "uint16_t", "literal:65536")).toBe(false);
    expect(check("send", "float", "literal:1e50")).toBe(false);
    expect(check("send", "bool", "literal:do_work()")).toBe(false);
    expect(check("send", "color", "literal:green")).toBe(true);
    expect(check("send", "text", "literal:电量\0")).toBe(false);
  });

  it("replaces and clears one named input without disturbing other sources or committing invalid edits", () => {
    const { graph, profile, opts, doc, parsed } = businessGraph();
    expect(validateProfileLightweight(profile, doc, parsed)).toEqual([]);
    expect(getNodePorts(graph.nodes[1], opts).inputs.map((p) => p.id)).toEqual(["raw", "gain", "offset"]);
    expect(setInputSource(graph, "fn.gain", "api.gain", opts)).toBe(graph);
    const swapped = setInputSource(graph, "fn.gain", "bias.out", opts);
    expect(swapped.edges.filter((edge) => edge.to === "fn.gain")).toEqual([{ from: "bias.out", to: "fn.gain" }]);
    expect(() => setInputSource(swapped, "fn.gain", "fn.out", opts)).toThrow("环路");
    expect(() => setInputSource(swapped, "fn.gain", "api.arg0", opts)).toThrow("端口");
    expect(swapped.edges.find((edge) => edge.to === "fn.gain")?.from).toBe("bias.out");
    const cleared = setInputSource(swapped, "fn.gain", null, opts);
    expect(cleared.edges).toEqual(graph.edges.filter((edge) => edge.to !== "fn.gain"));
    profile.flows.main = cleared;
    expect(validateProfileLightweight(profile, doc, parsed)).toContainEqual(expect.objectContaining({
      code: "FLOW_MISSING_INPUT", flowId: "main", nodeId: "fn", message: expect.stringContaining("gain"),
    }));
    const withText = { ...cleared, nodes: [...cleared.nodes, { id: "txt", kind: "const", params: { type: "text", value: "1" } }] };
    expect(validateFlowEdgeCandidate(withText, { from: "txt.out", to: "fn.gain" }, opts).reason).toContain("类型不匹配");
  });

  it("preserves explicit API renames and disconnects inputs only on incompatible signature changes", () => {
    const { graph, opts, profile, parsed, doc } = businessGraph();
    const entry = graph.nodes[0];
    const args = ["gain", "percentage", "offset"].map((name) => ({ name, type: "float" }));
    const renamed = replaceFlowNode(graph, { ...entry, params: { ...entry.params, args } }, opts, { pct: "percentage" });
    expect(renamed.edges).toContainEqual({ from: "api.percentage", to: "fn.raw" });
    expect(renamed.edges).toContainEqual({ from: "api.gain", to: "fn.gain" });
    profile.flows = { main: renamed, other: graph };
    const changed = parseCFileFallback(file, "float scaled(float offset, int32_t gain, float pct) {return pct;}", "mk_hud");
    const result = reconcileCodeSignatures(profile, parsed, { [file]: changed });
    for (const flow of Object.values(result.flows)) {
      expect(flow.edges).toEqual([{ from: "fn.out", to: "bar.in" }, { from: "api.offset", to: "fn.offset" }]);
    }
    const missing = reconcileCodeSignatures(profile, parsed, {});
    expect(missing.flows.main.nodes).toContainEqual(graph.nodes[1]);
    expect(missing.flows.main.edges).toEqual([]);
    expect(validateProfileLightweight(missing, doc, {})).toContainEqual(expect.objectContaining({ code: "FLOW_UNKNOWN_CODE_FN", nodeId: "fn" }));
    expect(reconcileCodeSignatures(profile, {}, parsed)).toBe(profile);
    const reordered = parseCFileFallback(file, "float scaled(float gain, float offset, float raw) {return raw;}", "mk_hud");
    expect(reconcileCodeSignatures(profile, parsed, { [file]: reordered })).toBe(profile);
  });

  it("rejects ambiguous definitions while locating ports by the exact file and name", () => {
    const { profile, doc, parsed, graph } = businessGraph();
    const other = "different/power.c";
    const files = { ...parsed, [other]: parseCFileFallback(other, "int scaled(int ok) {return ok;}", "mk_hud") };
    const codeFunctions = indexCodeFunctions(files);
    expect(getNodePorts(graph.nodes[1], { codeFunctions }).outputs[0].type).toBe("float");
    expect(getNodePorts({ ...graph.nodes[1], params: { file: other } }, { codeFunctions }).outputs[0].type).toBe("bool");
    expect(validateProfileLightweight(profile, doc, files)).toContainEqual(expect.objectContaining({ code: "PROFILE_NAME_CONFLICT", file: other, line: 1 }));
  });

  it("propagates business symbol and parameter renames to every use, including runtime arguments", () => {
    const profile = mapping();
    const value: SymbolDecl = { id: "sensor", label: "读数", type: "int32", ref: { lang: "cpp", symbol: "::raw" } };
    const fn: SymbolDecl = { id: "power", label: "换算", type: "float", ref: {
      lang: "cpp", call: { callee: "::power.sample", args: [{ name: "raw", type: "float" }] },
    } };
    profile.symbols = [value, fn];
    profile.runtime.online = { lang: "cpp", call: { callee: "::online", args: [{ name: "v", type: "float", source: "symbol:sensor" }] } };
    const graph: FlowGraph = { nodes: [
      { id: "a", kind: "symbol_source", ref: "symbol:sensor", params: {} },
      { id: "b", kind: "external_fn", ref: "symbol:power", params: {} },
    ], edges: [{ from: "a.out", to: "b.raw" }] };
    profile.flows = { one: graph, two: graph };
    expect(() => updateProfileSymbol(profile, { ...value, id: "power" }, value.id)).toThrow("已存在");
    const updated = updateProfileSymbol(profile, { ...value, id: "level" }, value.id);
    const next = updateProfileSymbol(updated, { ...fn, id: "sample", ref: { lang: "cpp", call: {
      callee: "::power.sample", args: [{ name: "pct", type: "float" }],
    } } }, fn.id, { raw: "pct" });
    for (const flow of Object.values(next.flows)) {
      expect(flow.nodes.map((n) => n.ref)).toEqual(["symbol:level", "symbol:sample"]);
      expect(flow.edges).toEqual([{ from: "a.out", to: "b.pct" }]);
    }
    expect(next.runtime.online?.call?.args[0].source).toBe("symbol:level");
    expect(profile.runtime.online?.call?.args[0].source).toBe("symbol:sensor");
    const changed = updateProfileSymbol(next, { ...value, id: "level", type: "text" }, "level");
    expect(changed.runtime.online?.call?.args[0].source).toBeUndefined();
    expect(changed.flows.two.edges).toEqual([]);
    const removed = deleteProfileSymbol(next, "level");
    expect(removed.runtime.online?.call?.args[0].source).toBeUndefined();
    expect(removed.flows.one.nodes[0].ref).toBe("symbol:level");
    expect(removed.flows.two.edges).toEqual([]);
  });

  it("checks a mapping chain with fan-out, zero-arg direct calls and exact member paths", () => {
    const profile = mapping();
    const { doc, target, graph, parsed } = businessGraph();
    profile.runtime.online = { lang: "cpp", call: { callee: "::vehicle::link->IsOnline", args: [] } };
    profile.symbols = [
      { id: "sensor", label: "采样", type: "float", ref: { lang: "cpp", expr: "::board.raw" } },
      { id: "read", label: "读取", type: "float", ref: {
        lang: "cpp", call: { callee: "::board.read", args: [{ name: "raw", type: "float" }] },
      } },
    ];
    const next: FlowGraph = {
      nodes: [
        { id: "sensor", kind: "symbol_source", ref: "symbol:sensor", params: {} },
        { id: "sample", kind: "external_fn", ref: "symbol:read", params: {} },
        ...graph.nodes.slice(1),
      ],
      edges: [
        { from: "sensor.out", to: "sample.raw" },
        { from: "sample.out", to: "fn.raw" },
        { from: "sample.out", to: "fn.gain" },
        { from: "bias.out", to: "fn.offset" },
        { from: "fn.out", to: "bar.in" },
      ],
    };
    profile.flows.main = next;
    expect(validateProfileLightweight(profile, doc, parsed)).toEqual([]);
    profile.flows = {};
    profile.frames = [target.frameId];
    profile.bind = [{ target: target.target, period_ms: 50, source: { lang: "c", call: { callee: "get_power", args: [] } } }];
    expect(validateProfileLightweight(profile, doc, parsed)).toEqual([]);
    expect(serializeProfileToToml(profile)).toContain("period_ms = 50");
    profile.bind[0].source.call!.callee = "mk_hud_poll";
    expect(validateProfileLightweight(profile, doc, parsed)).toContainEqual(expect.objectContaining({ code: "PROFILE_NAME_CONFLICT" }));
  });

  it("diagnoses imported cycles, invalid direction, duplicate inputs and conflicting public names", () => {
    const { graph, doc, parsed, profile } = businessGraph();
    graph.edges.push({ from: "fn.out", to: "fn.raw" }, { from: "bar.in", to: "api.gain" });
    graph.nodes.push({ ...graph.nodes[3], id: "bias", params: { type: "bool", value: true } });
    graph.edges.push({ from: "bias.out", to: "fn.offset" });
    graph.nodes[0].params.name = "poll";
    const codes = validateProfileLightweight(profile, doc, parsed).map((d) => d.code);
    expect(codes).toEqual(expect.arrayContaining([
      "FLOW_CYCLE_DETECTED", "FLOW_PORT_MULTI_IN", "FLOW_UNKNOWN_PORT", "FLOW_TYPE_MISMATCH", "PROFILE_NAME_CONFLICT",
    ]));
  });

  it("uses scoped graphic IDs rather than display keys and rejects ambiguous direct targets", () => {
    const { doc, profile, parsed, target } = businessGraph();
    const frame = doc.frames.find((f) => f.id === target.frameId)!;
    doc.frames.push({ ...frame, id: "second", name: "副画面" });
    const options = collectGraphicTargetOptions(doc, ["second"]);
    expect(options.every((o) => o.frameId === "second")).toBe(true);
    expect(options.some((o) => o.field === "width" && o.valueType === "int32")).toBe(true);
    profile.api.push({ name: "direct", target: target.target, type: "float", group: "power", public: true });
    expect(validateProfileLightweight(profile, doc, parsed)).toContainEqual(expect.objectContaining({ code: "PROFILE_UNKNOWN_TARGET" }));
    profile.frames = ["second"];
    expect(validateProfileLightweight(profile, doc, parsed)).toContainEqual(expect.objectContaining({ code: "FLOW_UNKNOWN_SINK_TARGET", nodeId: "bar" }));
    profile.frames = [frame.id];
    expect(validateProfileLightweight(profile, doc, parsed)).toEqual([]);
  });

  it("checks file and directory collisions in both orders and preserves safe legacy names", () => {
    for (const bad of ["../x.c", "/x.c", "x\\y.h", "C:/x.c", "a//b.c", "a/./b.c", "a;b.c", "a\nb.h", "foo.C", "script.txt"]) {
      expect(validateCodePath(bad, [])).not.toBeNull();
    }
    expect(validateCodePath("Logic/POWER.c", [file])).not.toBeNull();
    expect(validateCodePath("logic/power.c/nested.h", [file])).not.toBeNull();
    expect(validateCodePath(file, ["logic/power.c/nested.h"])).not.toBeNull();
    expect(validateCodePath("adapters/board.hpp", [file])).toBeNull();
    const legacy = "电量/换算.c";
    const parsed = parseCFileFallback(legacy, source, "mk_hud");
    expect(parsed.path).toBe(legacy);
    expect(validateProfileLightweight(createDefaultProfile(), undefined, { [legacy]: parsed })).toEqual([]);
    const unsafe = parseCFileFallback("../bad.c", "", "mk_hud");
    expect(validateProfileLightweight(createDefaultProfile(), undefined, { [unsafe.path]: unsafe }))
      .toContainEqual(expect.objectContaining({ code: "PROFILE_INVALID_CODE_PATH", file: "../bad.c" }));
  });

  it("lists only external C definitions, preserving unsupported signatures without coercion", () => {
    const code = [
      "static float hidden(void) { return 0; }", "#if 0", "float off(void) {}", "#endif",
      "float prototype(int32_t n);", "// 读取字符串", 'const char *label(int ok) { return ok ? "}" : "{"; }',
      "double unsupported(uint16_t n) { return n; }", "float unnamed(float) { return 0; }",
      "mk_hud_color_t pick(bool ready) { /* } */ return 0; }",
    ].join("\r\n");
    const fns = parseCFileFallback(file, code, "mk_hud").functions;
    expect(fns.map((fn) => fn.name)).toEqual(["label", "unsupported", "unnamed", "pick"]);
    expect(fns[0]).toMatchObject({ startLine: 7, portReturn: "text", wireable: true, docComment: "// 读取字符串" });
    expect(fns[1].portReturn).toBeUndefined();
    expect(fns[1].params[0].portType).toBeUndefined();
    expect(fns[2].wireable).toBe(false);
    expect(fns[3].portReturn).toBe("color");
    for (const path of ["logic/power.h", "adapters/board.cpp", "adapters/board.hpp"]) {
      expect(parseCFileFallback(path, code, "mk_hud").functions).toEqual([]);
    }
  });

  it("preserves measured dimensions without mutating FlowGraph and commits final drag position", () => {
    const rfNodes: Node<{ label: string }>[] = [
      { id: "n1", position: { x: 100, y: 120 }, data: { label: "Node 1" } },
      { id: "n2", position: { x: 320, y: 120 }, data: { label: "Node 2" } },
    ];

    const dimChanges = new NodeChangeset<Node<{ label: string }>>([
      { id: "n1", type: "dimensions", dimensions: { width: 210, height: 84 } },
    ]);
    const dimRes = applyFlowNodeChangeset({
      flowId: "main",
      changes: dimChanges,
      rfNodes,
      currentRuntime: {},
      currentSelectedId: null,
    });
    expect(dimRes.shouldMutateGraph).toBe(false);
    expect(dimRes.runtimeChanged).toBe(true);
    expect(dimRes.nextRuntime[flowNodeRuntimeKey("main", "n1")]?.measured).toEqual({
      width: 210,
      height: 84,
    });

    const selectChanges = new NodeChangeset<Node<{ label: string }>>([
      { id: "n1", type: "select", selected: true },
    ]);
    const selRes = applyFlowNodeChangeset({
      flowId: "main",
      changes: selectChanges,
      rfNodes,
      currentRuntime: dimRes.nextRuntime,
      currentSelectedId: null,
    });
    expect(selRes.shouldMutateGraph).toBe(false);
    expect(selRes.selectionChanged).toBe(true);
    expect(selRes.nextSelectedId).toBe("n1");

    const dragChanges = new NodeChangeset<Node<{ label: string }>>([
      { id: "n1", type: "position", dragging: true, position: { x: 145.6, y: 199.2 } },
    ]);
    const dragRes = applyFlowNodeChangeset({
      flowId: "main",
      changes: dragChanges,
      rfNodes,
      currentRuntime: selRes.nextRuntime,
      currentSelectedId: selRes.nextSelectedId,
    });
    expect(dragRes.shouldMutateGraph).toBe(false);
    expect(dragRes.nextRuntime[flowNodeRuntimeKey("main", "n1")]?.dragPosition).toEqual({
      x: 145.6,
      y: 199.2,
    });

    const dropChanges = new NodeChangeset<Node<{ label: string }>>([
      { id: "n1", type: "position", dragging: false, position: { x: 145.6, y: 199.2 } },
    ]);
    const dropRes = applyFlowNodeChangeset({
      flowId: "main",
      changes: dropChanges,
      rfNodes,
      currentRuntime: dragRes.nextRuntime,
      currentSelectedId: dragRes.nextSelectedId,
    });
    expect(dropRes.shouldMutateGraph).toBe(true);
    expect(dropRes.committedPositions).toEqual({ n1: [146, 199] });
    expect(dropRes.nextRuntime[flowNodeRuntimeKey("main", "n1")]?.dragPosition).toBeUndefined();

    const removeChanges = new NodeChangeset<Node<{ label: string }>>([
      { id: "n1", type: "remove" },
    ]);
    const rmRes = applyFlowNodeChangeset({
      flowId: "main",
      changes: removeChanges,
      rfNodes,
      currentRuntime: dropRes.nextRuntime,
      currentSelectedId: "n1",
    });
    expect(rmRes.shouldMutateGraph).toBe(true);
    expect(rmRes.removedIds).toEqual(["n1"]);
    expect(rmRes.nextSelectedId).toBeNull();
    expect(rmRes.nextRuntime[flowNodeRuntimeKey("main", "n1")]).toBeUndefined();
  });

  it("handles edge selection locally and only mutates FlowGraph on structural edge changes", () => {
    const rfEdges: Edge[] = [{ id: "e1", source: "n1", target: "n2" }];

    const selEdge = new EdgeChangeset<Edge>([{ id: "e1", type: "select", selected: true }]);
    const selRes = applyFlowEdgeChangeset({
      changes: selEdge,
      rfEdges,
      currentSelectedEdgeIds: new Set(),
    });
    expect(selRes.shouldMutateGraph).toBe(false);
    expect(selRes.selectionChanged).toBe(true);
    expect(selRes.nextSelectedEdgeIds.has("e1")).toBe(true);

    const rmEdge = new EdgeChangeset<Edge>([{ id: "e1", type: "remove" }]);
    const rmRes = applyFlowEdgeChangeset({
      changes: rmEdge,
      rfEdges,
      currentSelectedEdgeIds: selRes.nextSelectedEdgeIds,
    });
    expect(rmRes.shouldMutateGraph).toBe(true);
    expect(rmRes.nextRfEdges).toEqual([]);
    expect(rmRes.nextSelectedEdgeIds.size).toBe(0);
  });

  it("slices UTF-8 byte offsets accurately with Chinese comments and quotes non-ASCII flow IDs", () => {
    const cSrc = `/* 中文注释 */\nfloat mk_test(float x) {\n    return x * 2.0f;\n}\n`;
    const parsed = parseCFileFallback("nodes.c", cSrc, "mk_hud");
    expect(parsed.functions).toHaveLength(1);
    const body = sliceUtf8Bytes(
      cSrc,
      parsed.functions[0].bodyStartByte,
      parsed.functions[0].bodyEndByte,
    );
    expect(body).toContain("return x * 2.0f;");

    expect(parsed.functions[0].startLine).toBe(2);
    expect(sliceUtf8Bytes(cSrc, parsed.functions[0].startByte, parsed.functions[0].bodyStartByte))
      .toBe("/* 中文注释 */\nfloat mk_test(float x) ");

    const p = createDefaultProfile();
    p.prefix = "";
    p.flows = { "主流程 1": { nodes: [], edges: [] } };
    expect(serializeProfileToToml(p)).toContain('[flows."主流程 1"]');
    expect(validateProfileLightweight(p).some((d) => d.code === "PROFILE_INVALID_PREFIX")).toBe(true);
  });
});
