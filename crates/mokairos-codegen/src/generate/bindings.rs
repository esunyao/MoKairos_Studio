//! Emit only referenced host declarations. C++ stays behind a typed C ABI.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde::Serialize;

use crate::codefile::CodeFunctionInfo;
use crate::profile::{
    CodegenMode, CodegenProfile, FlowValueType, ModeOrRef, SymbolLang, SymbolRef, TransportKind,
    encode_literal,
};

#[derive(Serialize)]
struct CppShim {
    signature: String,
    body: String,
}

#[derive(Default, Serialize)]
pub(super) struct Bindings {
    c_includes: BTreeSet<String>,
    c_decls: Vec<String>,
    cpp_includes: BTreeSet<String>,
    cpp_decls: Vec<String>,
    cpp_shims: Vec<CppShim>,
    needs_stdbool: bool,
    #[serde(skip)]
    pub(super) runtime: BTreeMap<&'static str, String>,
}

pub(super) fn format_params(head: &str, params: &[String]) -> String {
    if params.is_empty() {
        return "void".into();
    }
    let flat_len = head.len() + params.iter().map(String::len).sum::<usize>() + params.len() * 2 + 2;
    if flat_len > 100 {
        format!("\n    {}\n", params.join(",\n    "))
    } else {
        params.join(", ")
    }
}

fn invocation(name: &str, args: &[String]) -> String {
    if args.is_empty() {
        return format!("{name}()");
    }
    // Reserve room for the enclosing return, assignment or cast.
    if name.len() + args.iter().map(String::len).sum::<usize>() + args.len() * 2 > 52 {
        format!("{name}(\n        {}\n    )", args.join(",\n        "))
    } else {
        format!("{name}({})", args.join(", "))
    }
}

fn value_expr(reference: &SymbolRef) -> &str {
    reference.expr.as_deref().map(str::trim).filter(|s| !s.is_empty())
        .or(reference.symbol.as_deref()).unwrap_or_default().trim()
}

fn boundary_type(ty: &str, prefix: &str) -> String {
    match ty {
        "int32" => "int32_t".into(),
        "bool" => "int".into(),
        "color" => format!("{prefix}_color_t"),
        "text" => "const char*".into(),
        _ => ty.into(),
    }
}

fn typed_argument(ty: &str, expression: &str, prefix: &str, lang: SymbolLang) -> String {
    if ty == "bool" {
        return format!("(({expression}) != 0)");
    }
    let ty = boundary_type(ty, prefix);
    match lang {
        SymbolLang::Cpp => format!("static_cast<{ty}>({expression})"),
        SymbolLang::C => format!("({ty})({expression})"),
    }
}

impl Bindings {
    pub(super) fn has_cpp(&self) -> bool {
        !self.cpp_shims.is_empty()
    }

    fn register_symbol_include(&mut self, reference: &SymbolRef) {
        let (includes, decls) = match reference.lang {
            SymbolLang::C => (&mut self.c_includes, &mut self.c_decls),
            SymbolLang::Cpp => (&mut self.cpp_includes, &mut self.cpp_decls),
        };
        if let Some(path) = reference.include.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            includes.insert(path.to_owned());
        }
        if let Some(decl) = reference.decl.as_deref().map(str::trim).filter(|s| !s.is_empty())
            && !decls.iter().any(|d| d == decl)
        {
            self.needs_stdbool |= reference.lang == SymbolLang::C && decl.contains("bool");
            decls.push(decl.to_owned());
        }
    }

    fn shim(&mut self, ret: &str, name: &str, params: &[String], body: String) {
        let head = format!("{ret} {name}");
        let args = format_params(&format!("extern \"C\" {head}"), params);
        let signature = format!("{head}({args})");
        self.c_decls.push(format!("{signature};"));
        self.cpp_shims.push(CppShim { signature, body });
    }

    pub(super) fn read_value(&mut self, reference: &SymbolRef, name: &str, ret: &str) -> String {
        self.register_symbol_include(reference);
        let call;
        let expr = if let Some(spec) = &reference.call {
            call = invocation(&spec.callee, &[]);
            call.as_str()
        } else {
            value_expr(reference)
        };
        if reference.lang == SymbolLang::C {
            return format!("({expr})");
        }
        self.shim(ret, name, &[], format!("return static_cast<{ret}>({expr});"));
        format!("{name}()")
    }

    pub(super) fn business_symbols(
        &mut self,
        profile: &CodegenProfile,
    ) -> HashMap<String, (FlowValueType, String)> {
        let used: HashSet<_> = profile.flows.values().flat_map(|g| &g.nodes)
            .filter(|n| matches!(n.kind.as_str(), "symbol_source" | "external_fn"))
            .filter_map(|n| n.node_ref.as_deref()?.strip_prefix("symbol:"))
            .collect();
        let prefix = &profile.prefix;
        let mut getters = HashMap::new();
        for sym in profile.symbols.iter().filter(|s| used.contains(s.id.as_str())) {
            let reference = &sym.target_ref;
            let name = format!("{prefix}__sym_{}", sym.id);
            let ret = sym.value_type.c_type(prefix);
            let getter = if let Some(call) = &reference.call {
                self.register_symbol_include(reference);
                if reference.lang == SymbolLang::C {
                    call.callee.clone()
                } else {
                    let mut params = Vec::new();
                    let mut args = Vec::new();
                    for arg in &call.args {
                        let ty = boundary_type(&arg.arg_type, prefix);
                        let var = format!("arg_{}", arg.name);
                        params.push(format!("{ty} {var}"));
                        args.push(if arg.arg_type == "bool" { format!("{var} != 0") } else { var });
                    }
                    let expr = invocation(&call.callee, &args);
                    self.shim(&ret, &name, &params, format!("return static_cast<{ret}>({expr});"));
                    name
                }
            } else {
                self.read_value(reference, &name, &ret)
            };
            getters.insert(sym.id.clone(), (sym.value_type, getter));
        }
        getters
    }

    pub(super) fn declare_code_functions(
        &mut self,
        profile: &CodegenProfile,
        functions: &BTreeMap<String, Vec<CodeFunctionInfo>>,
    ) {
        let used: HashSet<_> = profile.flows.values().flat_map(|g| &g.nodes)
            .filter(|n| n.kind == "code_fn")
            .filter_map(|n| Some((n.params.get("file")?.as_str()?, n.node_ref.as_deref()?)))
            .collect();
        for (path, entries) in functions {
            for f in entries.iter().filter(|f| used.contains(&(path.as_str(), f.name.as_str()))) {
                let head = format!("extern {} {}", f.return_type, f.name);
                let params: Vec<_> = f.params.iter().map(|p| format!("{} {}", p.c_type, p.name)).collect();
                self.needs_stdbool |= f.return_type == "bool" || f.params.iter().any(|p| p.c_type == "bool");
                self.c_decls.push(format!("{head}({});", format_params(&head, &params)));
            }
        }
    }

    // Called after profile validation: the source set and its types are known for every slot.
    fn host_expression(
        &mut self,
        profile: &CodegenProfile,
        reference: &SymbolRef,
        inputs: &[(&str, &str)],
    ) -> String {
        self.register_symbol_include(reference);
        let lang = reference.lang;
        let prefix = &profile.prefix;
        if let Some(call) = &reference.call {
            let mut args = Vec::with_capacity(call.args.len());
            for arg in &call.args {
                let source = arg.source.as_deref().expect("validated argument source");
                let ty = &arg.arg_type;
                let value = if let Some(id) = source.strip_prefix("symbol:") {
                    let sym = profile.symbols.iter().find(|s| s.id == id).expect("validated symbol");
                    self.register_symbol_include(&sym.target_ref);
                    typed_argument(ty, value_expr(&sym.target_ref), prefix, lang)
                } else if let Some(literal) = source.strip_prefix("literal:") {
                    let expr = encode_literal(ty, literal, prefix, lang).expect("validated literal");
                    typed_argument(ty, &expr, prefix, lang)
                } else if let Some(context) = source.strip_prefix("context:") {
                    typed_argument(ty, context, prefix, lang)
                } else if source == "null" {
                    if lang == SymbolLang::Cpp { "nullptr".into() } else { "NULL".into() }
                } else {
                    let native = inputs.iter().find(|(_, name)| *name == source).expect("validated input");
                    if ty == native.0 { source.to_owned() } else { typed_argument(ty, source, prefix, lang) }
                };
                args.push(value);
            }
            return invocation(&call.callee, &args);
        }
        let expr = value_expr(reference);
        if reference.expr.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            return inputs.iter().fold(expr.to_owned(), |text, (_, name)| {
                text.replace(&format!("{{{name}}}"), name)
            });
        }
        if inputs.is_empty() {
            expr.to_owned()
        } else {
            invocation(expr, &inputs.iter().map(|(_, s)| s.to_string()).collect::<Vec<_>>())
        }
    }

    pub(super) fn runtime_calls(&mut self, profile: &CodegenProfile) {
        if profile.mode == CodegenMode::Api {
            return;
        }
        let rt = &profile.runtime;
        let transport = &profile.transport;
        let frame = transport.kind == TransportKind::Frame;
        let tx = format!("{}_tx_t", profile.prefix);
        fn custom(slot: &ModeOrRef, frame: bool) -> Option<&SymbolRef> {
            match slot {
                ModeOrRef::Ref(r) if frame => Some(r),
                _ => None,
            }
        }
        let crc_inputs: &[(&str, &str)] = &[("uint8_t*", "buf"), ("size_t", "len")];
        let slots = [
            ("robot_id", rt.robot_id.as_ref(), "uint16_t", &[][..]),
            ("online", rt.online.as_ref(), "int", &[][..]),
            ("now_ms", rt.now_ms.as_ref(), "uint32_t", &[][..]),
            ("port_ready", rt.port_ready.as_ref(), "int", &[][..]),
            ("lock", rt.lock.as_ref(), "void", &[][..]),
            ("unlock", rt.unlock.as_ref(), "void", &[][..]),
            ("crc8", custom(&transport.crc8, frame), "void", crc_inputs),
            ("crc16", custom(&transport.crc16, frame), "void", crc_inputs),
            ("next_seq", custom(&transport.seq, frame), "uint8_t", &[][..]),
            if frame {
                ("write", transport.write.as_ref(), tx.as_str(), &[("const uint8_t*", "buf"), ("size_t", "len")][..])
            } else {
                ("send", transport.send.as_ref(), tx.as_str(), &[("uint16_t", "cmd_id"), ("const uint8_t*", "data"), ("size_t", "len")][..])
            },
        ];
        for (slot, reference, ret, inputs) in slots {
            let Some(r) = reference.filter(|r| !r.is_empty()) else { continue };
            let mut expr = self.host_expression(profile, r, inputs);
            if matches!(slot, "lock" | "unlock") && r.symbol.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                expr.push_str("()");
            }
            let sending = matches!(slot, "send" | "write");
            if r.lang == SymbolLang::C {
                self.runtime.insert(slot, if sending { send_body(profile, r, &expr) } else { expr });
                continue;
            }
            let body = if sending {
                send_body(profile, r, &expr)
            } else if ret == "void" {
                format!("{expr};")
            } else if ret == "int" {
                format!("return ({expr}) ? 1 : 0;")
            } else {
                format!("return static_cast<{ret}>({expr});")
            };
            let name = format!("{}__bind_{slot}", profile.prefix);
            let params: Vec<_> = inputs.iter().map(|(ty, n)| format!("{ty} {n}")).collect();
            self.shim(ret, &name, &params, body);
            let args: Vec<_> = inputs.iter().map(|(_, n)| n.to_string()).collect();
            let call = invocation(&name, &args);
            self.runtime.insert(slot, if sending { format!("return {call};") } else { call });
        }
    }
}

fn send_body(profile: &CodegenProfile, reference: &SymbolRef, expr: &str) -> String {
    let upper = profile.prefix.to_ascii_uppercase();
    let result = reference.call.as_ref().and_then(|c| c.result.as_deref());
    let mut body = String::new();
    let success = match result {
        Some("tx") => return format!("return {expr};"),
        Some("bool") => format!("({expr})"),
        _ => {
            let cast = match reference.lang {
                SymbolLang::C => format!("(int64_t)({expr})"),
                SymbolLang::Cpp => format!("static_cast<int64_t>({expr})"),
            };
            body.push_str(&format!("const int64_t ret = {cast};\n    "));
            if result == Some("payload_plus_9") {
                "ret == (int64_t)len + 9".to_owned()
            } else if result.is_none() && profile.transport.kind == TransportKind::Payload
                && let Some(ok) = profile.transport.send_ok.as_deref().filter(|s| !s.trim().is_empty())
            {
                ok.replace("{ret}", "ret").replace("{len}", "((int64_t)len)")
            } else {
                "ret == (int64_t)len".to_owned()
            }
        }
    };
    body.push_str(&format!("return ({success})\n        ? {upper}_TX_ACCEPTED\n        : {upper}_TX_FAULT;"));
    body
}
