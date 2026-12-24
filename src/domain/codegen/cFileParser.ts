import { isCIdentifier } from "./profileValidation";
import type { CodeFunctionInfo, CodeParam, FlowValueType, ParsedCodeFile } from "./types";

function mapCTypeToPort(type: string, prefix: string): FlowValueType | undefined {
  if (type === "int32_t") return "int32";
  if (type === "float") return "float";
  if (type === "int" || type === "bool" || type === "_Bool") return "bool";
  if (type === `${prefix}_color_t`) return "color";
  if (type === "const char*") return "text";
  return undefined;
}

function normalizeType(type: string): string {
  return type.trim().replace(/\s+/g, " ").replace(/ \*/g, "*");
}

/** 保留不支持的原型，绝不按位置生成伪参数名。 */
function signature(header: string, prefix: string) {
  const clean = header.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ").trim();
  const open = clean.indexOf("(");
  if (open < 1 || !clean.endsWith(")") || clean.includes("=")) return;
  const head = clean.slice(0, open).trim();
  if (/\b(?:static|typedef)\b/.test(head)) return;
  const name = /[A-Za-z_]\w*$/.exec(head)?.[0];
  if (!name) return;
  const returnType = normalizeType(head.slice(0, -name.length).replace(/^extern\s+/, ""));
  if (!returnType) return;
  const portReturn = mapCTypeToPort(returnType, prefix);
  let unsupportedReason = portReturn ? undefined : `不支持的返回类型 ${returnType}`;
  if (!isCIdentifier(name)) unsupportedReason = `无效的函数名 ${name}`;
  const params: CodeParam[] = [];
  const raw = clean.slice(open + 1, -1).trim();
  if (raw && raw !== "void") {
    for (const part of raw.split(",")) {
      const p = part.trim();
      const arg = /\b[A-Za-z_]\w*$/.exec(p)?.[0];
      const cType = arg ? normalizeType(p.slice(0, -arg.length)) : "";
      if (!arg || !cType || !isCIdentifier(arg) || params.some((param) => param.name === arg)) {
        unsupportedReason ??= `参数 ${p} 无法识别或名称重复`;
        params.push({ name: p, cType: cType || p });
      } else {
        const portType = mapCTypeToPort(cType, prefix);
        if (!portType) unsupportedReason ??= `参数 ${arg} 的类型 ${cType} 不支持连线`;
        params.push({ name: arg, cType, portType });
      }
    }
  }
  return { name, returnType, portReturn, params, wireable: !unsupportedReason, unsupportedReason };
}

/** 浏览器预检只解析 .c 顶层定义；跳过注释、字面量、条件编译块和函数体中的嵌套作用域。 */
export function parseCFileFallback(path: string, content: string, prefix: string): ParsedCodeFile {
  const parsed: ParsedCodeFile = { path, blocks: [], functions: [], diagnostics: [] };
  if (!path.endsWith(".c")) return parsed;
  const encoder = new TextEncoder();
  let byteCursor = 0;
  let charCursor = 0;
  let line = 1;
  function advance(end: number): number {
    for (let i = charCursor; i < end; i++) if (content[i] === "\n") line++;
    byteCursor += encoder.encode(content.slice(charCursor, end)).length;
    charCursor = end;
    return byteCursor;
  }

  // 非空白首字符确定声明行；紧邻的整行注释只影响字节起点，不影响跳转行号。
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|#(?:\\\r?\n|[^\n])*|[{};]|[^\s{};#"'/]+|\//g;
  let depth = 0;
  let conditional = 0;
  let declaration = -1;
  let brace = -1;
  let comment = -1;
  let commentEnd = -1;
  for (const match of content.matchAll(tokens)) {
    const token = match[0];
    const index = match.index!;
    if (token[0] === "#") {
      if (/^#\s*(?:if|ifdef|ifndef)\b/.test(token)) conditional++;
      if (/^#\s*endif\b/.test(token) && conditional) conditional--;
      if (!depth) comment = declaration = -1;
      continue;
    }
    if (conditional) continue;
    if (token === "}") {
      if (!depth || --depth !== 0) continue;
      if (declaration !== -1) {
        const info = signature(content.slice(declaration, brace), prefix);
        if (info) {
          const startByte = advance(comment === -1 ? declaration : comment);
          advance(declaration);
          const startLine = line;
          const bodyStartByte = advance(brace);
          const endByte = advance(index + 1);
          const fn: CodeFunctionInfo = {
            ...info, startByte, startLine, bodyStartByte, bodyEndByte: endByte, endByte,
            docComment: comment === -1 ? undefined : content.slice(comment, declaration).trim(),
          };
          parsed.functions.push(fn);
          const previousEnd = parsed.blocks[parsed.blocks.length - 1]?.endByte ?? 0;
          if (previousEnd < startByte) parsed.blocks.push({ kind: "verbatim", startByte: previousEnd, endByte: startByte });
          parsed.blocks.push({ kind: "function", function: fn, startByte, endByte });
        }
      }
      comment = declaration = -1;
      continue;
    }
    if (token === "{") {
      if (depth++ === 0) brace = index;
      continue;
    }
    if (depth) continue;
    if (token === ";") {
      comment = declaration = -1;
      continue;
    }
    if (declaration !== -1) continue;
    if (comment !== -1 && !/^\r?\n[ \t]*$/.test(content.slice(commentEnd, index))) comment = -1;
    if (token.startsWith("//") || token.startsWith("/*")) {
      const lineStart = content.lastIndexOf("\n", index - 1) + 1;
      if (comment === -1 && !content.slice(lineStart, index).trim()) comment = lineStart;
      commentEnd = index + token.length;
    } else declaration = index;
  }
  if (charCursor < content.length) parsed.blocks.push({ kind: "verbatim", startByte: byteCursor, endByte: advance(content.length) });
  return parsed;
}
