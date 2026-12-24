import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/snippet/browser/snippetController2.js";
import "monaco-editor/languages/definitions/cpp/register.js";
import "monaco-editor/languages/definitions/ini/register.js";
import type { ParsedCodeFile } from "@/domain/codegen/types";

let initialized = false;
let completions: Omit<monaco.languages.CompletionItem, "range">[] = [];

export function ensureMonacoSetup(): typeof monaco {
  if (initialized) return monaco;
  const environment: monaco.Environment = { getWorker: () => new EditorWorker() };
  Object.assign(self, { MonacoEnvironment: environment });
  monaco.languages.registerCompletionItemProvider(["c", "cpp"], {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      return { suggestions: completions.map((item) => ({ ...item, range })) };
    },
  });
  initialized = true;
  return monaco;
}

function functionItem(name: string, params: string[], detail: string) {
  const args = params.map((param, i) => `\${${i + 1}:${param}}`).join(", ");
  return {
    label: name,
    kind: monaco.languages.CompletionItemKind.Function,
    insertText: `${name}(${args})`,
    insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
    detail,
  };
}

export function updateMonacoCompletionContext(
  prefix: string,
  publicHeader: string,
  parsedFiles: Record<string, ParsedCodeFile>,
): void {
  completions = [];
  // 只采纳公开头中的最终枚举名和声明，保留生成器分配的去重后缀。
  for (const [, name] of publicHeader.matchAll(/^\s*([A-Z_][A-Z0-9_]*)\s*=/gm)) {
    if (!name.startsWith(`${prefix.toUpperCase()}_`)) continue;
    completions.push({ label: name, kind: monaco.languages.CompletionItemKind.EnumMember, insertText: name, detail: `${prefix}.h` });
  }
  for (const [signature, name, params] of publicHeader.matchAll(/^\s*\w+\s+(\w+)\s*\(([^()]*)\)\s*;/gm)) {
    if (!name.startsWith(`${prefix}_`)) continue;
    const names = !params.trim() || params.trim() === "void" ? [] : params.split(",").map((p) => /\w+$/.exec(p.trim())?.[0] ?? "");
    completions.push(functionItem(name, names, signature.trim().replace(/\s+/g, " ")));
  }
  for (const file of Object.values(parsedFiles)) {
    for (const fn of file.functions) {
      const signature = `${fn.returnType} ${fn.name}(${fn.params.map((p) => `${p.cType} ${p.name}`).join(", ")})`;
      completions.push(functionItem(fn.name, fn.params.map((p) => p.name), `${signature} · ${file.path}`));
    }
  }
}
