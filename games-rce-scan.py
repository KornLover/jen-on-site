#!/usr/bin/env python3
"""
Jen-On Game Archive — staged Python RCE scanner.

Reads an uploaded .py file without executing it, checks it against the
signature database (games-rce-patterns.json) with both a Python AST pass
and regex signature rules, and prints one JSON object to stdout.

Safe by design:
  * source is only parsed with ast.parse() — never imported or run
  * runs isolated with -I -S, a size cap, and is killed by the PHP wrapper
    after a short timeout
  * repo source must be a single JSON object; diagnostics go to stderr
"""
from __future__ import annotations

import ast
import io
import json
import re
import sys
import tokenize

MAX_BYTES = 2 * 1024 * 1024
MAX_FINDINGS = 60
MAX_MATCHES_PER_RULE = 12

FLAG_MAP = {
    "i": re.IGNORECASE,
    "m": re.MULTILINE,
    "s": re.DOTALL,
    "x": re.VERBOSE,
}


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True, separators=(",", ":")))
    sys.stdout.write("\n")


def fail(message):
    emit({
        "ok": False,
        "scanner": "python-ast+rce-db",
        "error": message,
        "findings": [],
    })
    sys.exit(0)


def parse_args(argv):
    db_path = None
    file_path = None
    i = 1
    while i < len(argv):
        arg = argv[i]
        if arg == "--db" and i + 1 < len(argv):
            db_path = argv[i + 1]
            i += 2
        elif arg == "--file" and i + 1 < len(argv):
            file_path = argv[i + 1]
            i += 2
        else:
            fail("Unsupported scanner argument.")
    if not db_path or not file_path:
        fail("Scanner requires --db and --file.")
    return db_path, file_path


def load_db(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = fh.read()
        db = json.loads(raw)
    except Exception as exc:
        fail("Could not read signature database: " + str(exc))
    if not isinstance(db, dict) or not isinstance(db.get("rules"), list):
        fail("Signature database is malformed (missing rules[]).")
    return db


def read_source(path):
    try:
        with open(path, "rb") as fh:
            raw = fh.read(MAX_BYTES + 1)
    except Exception as exc:
        fail("Could not read uploaded file: " + str(exc))
    if len(raw) > MAX_BYTES:
        fail("Python file is larger than 2 MiB; too large to scan safely.")
    if b"\x00" in raw:
        fail("Python file contains NUL bytes and cannot be scanned as source.")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        fail("Python file is not valid UTF-8, so it cannot be scanned.")


def line_offsets(src):
    offsets = [0]
    for line in src.splitlines(keepends=True):
        offsets.append(offsets[-1] + len(line))
    return offsets


def mask_range(chars, offsets, start, end):
    try:
        a = offsets[start[0] - 1] + start[1]
        b = offsets[end[0] - 1] + end[1]
    except Exception:
        return
    b = min(b, len(chars))
    for i in range(max(0, a), b):
        if chars[i] not in ("\n", "\r"):
            chars[i] = " "


def prepare_sources(src):
    """
    Return (code_only, no_comments).
      code_only: comments AND string literal contents blanked (spaces) so
                 docstrings/strings don't trigger API-call signatures.
      no_comments: comments blanked, strings kept for payload signatures.
    Line/column positions are preserved in both.
    """
    offsets = line_offsets(src)
    code_chars = list(src)
    nc_chars = list(src)
    string_tokens = {getattr(tokenize, "STRING", -1)}
    for name in ("FSTRING_MIDDLE",):
        val = getattr(tokenize, name, None)
        if val is not None:
            string_tokens.add(val)
    try:
        for tok in tokenize.generate_tokens(io.StringIO(src).readline):
            if tok.type == tokenize.COMMENT:
                mask_range(nc_chars, offsets, tok.start, tok.end)
                mask_range(code_chars, offsets, tok.start, tok.end)
            elif tok.type in string_tokens:
                mask_range(code_chars, offsets, tok.start, tok.end)
    except (tokenize.TokenError, IndentationError, SyntaxError):
        # AST parse will reject invalid source; keep raw scan data as fallback.
        pass
    return "".join(code_chars), "".join(nc_chars)


class AliasResolver:
    """Resolve import aliases so `import os as o; o.system()` is seen as os.system."""

    def __init__(self, tree):
        self.aliases = {}
        self.wildcards = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for a in node.names:
                    if a.asname:
                        self.aliases[a.asname] = a.name
                    else:
                        top = a.name.split(".")[0]
                        self.aliases.setdefault(top, top)
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                for a in node.names:
                    if a.name == "*":
                        if mod:
                            self.wildcards.add(mod)
                    else:
                        local = a.asname or a.name
                        self.aliases[local] = (mod + "." + a.name) if mod else a.name

    @staticmethod
    def parts(node):
        if isinstance(node, ast.Name):
            return [node.id]
        if isinstance(node, ast.Attribute):
            base = AliasResolver.parts(node.value)
            if base is None:
                return None
            return base + [node.attr]
        return None

    def resolve(self, node):
        parts = self.parts(node)
        if not parts:
            return None
        first = parts[0]
        target = self.aliases.get(first)
        if target:
            parts = [target] + parts[1:]
        return ".".join(parts)

    def candidates(self, node):
        resolved = self.resolve(node)
        out = [resolved] if resolved else []
        if isinstance(node, ast.Name) and node.id not in self.aliases:
            for mod in self.wildcards:
                out.append(mod + "." + node.id)
        return out


def target_matches(target, pattern):
    if not target:
        return False
    if pattern.endswith("*"):
        return target.startswith(pattern[:-1])
    return target == pattern


def any_target_matches(candidates, patterns):
    for cand in candidates:
        for pat in patterns:
            if target_matches(cand, pat):
                return cand, pat
    return None, None


def literal_string(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left = literal_string(node.left)
        right = literal_string(node.right)
        if left is not None and right is not None:
            return left + right
    return None


def compile_flags(spec):
    flags = 0
    for ch in str(spec or ""):
        flags |= FLAG_MAP.get(ch, 0)
    return flags


def excerpt(text, limit=90):
    text = re.sub(r"\s+", " ", text or "").strip()
    if len(text) > limit:
        return text[: limit - 1] + "…"
    return text


def scan(db, src):
    code_only, no_comments = prepare_sources(src)
    rules = db.get("rules", [])
    combo_rules = db.get("combo_rules", [])
    dyn_modules = [str(x) for x in db.get("dynamic_attribute_modules", [])]
    dyn_names = [str(x) for x in db.get("dynamic_attribute_names", [])]
    enforcement = str(db.get("enforcement") or "warn").lower()
    if enforcement not in ("warn", "block"):
        enforcement = "warn"
    block_rule_ids = [str(x) for x in db.get("block_rule_ids", []) if isinstance(x, (str, int))]

    findings = []
    seen = set()

    def add(rule, line, match_text, detail=None):
        if len(findings) >= MAX_FINDINGS:
            return
        rid = str(rule.get("id") or "PY-RCE-UNKNOWN")
        ln = int(line) if isinstance(line, int) and line > 0 else 1
        key = (rid, ln)
        if key in seen:
            return
        seen.add(key)
        item = {
            "rule_id": rid,
            "title": str(rule.get("title") or "Suspicious Python code"),
            "severity": str(rule.get("severity") or "high"),
            "cwe": str(rule.get("cwe") or ""),
            "line": ln,
            "excerpt": excerpt(match_text),
        }
        desc = detail if detail is not None else rule.get("description")
        if desc:
            item["detail"] = str(desc)
        findings.append(item)

    # Parse with AST — never execute or import the code.
    # A syntax error doesn't stop the regex signature scan; it is returned as
    # a parse_error so the uploader gets a warning instead of a hard block.
    parse_error = ""
    tree = None
    try:
        tree = ast.parse(src, filename="<uploaded.py>", mode="exec")
    except SyntaxError as exc:
        parse_error = "Python could not be parsed (line %s: %s), so AST checks were skipped" % (exc.lineno or "?", exc.msg)
    except (ValueError, RecursionError, MemoryError) as exc:
        parse_error = "Python could not be parsed (%s), so AST checks were skipped" % type(exc).__name__

    resolver = AliasResolver(tree) if tree is not None else None

    # Index rules by id for AST-special findings.
    rules_by_id = {str(r.get("id")): r for r in rules if isinstance(r, dict)}

    # Compile regex rules first so bad database entries fail loudly.
    compiled_rules = []
    for rule in rules:
        if not isinstance(rule, dict):
            fail("Signature database rule is not an object.")
        regex_src = rule.get("regex")
        if regex_src:
            try:
                rx = re.compile(str(regex_src), compile_flags(rule.get("flags", "")))
            except re.error as exc:
                fail("Invalid signature regex in %s: %s" % (rule.get("id"), exc))
            compiled_rules.append((rule, rx))
    compiled_combos = []
    for idx, rule in enumerate(combo_rules):
        if not isinstance(rule, dict) or not isinstance(rule.get("requires"), list):
            fail("Combo rule #%d is malformed." % (idx + 1))
        compiled = []
        for pat in rule["requires"]:
            try:
                compiled.append(re.compile(str(pat), compile_flags(rule.get("flags", ""))))
            except re.error as exc:
                fail("Invalid combo regex in %s: %s" % (rule.get("id"), exc))
        compiled_combos.append((rule, compiled))

    # 1. AST call / attribute / name detection (catches imports + aliases).
    calls_rules = []
    for rule in rules:
        if isinstance(rule, dict) and isinstance(rule.get("calls"), list) and rule["calls"]:
            calls_rules.append((rule, [str(x) for x in rule["calls"]]))

    ast_nodes = list(ast.walk(tree)) if tree is not None else []
    for node in ast_nodes:
        # Special case: getattr/setattr/delattr on a sensitive module or with
        # a dangerous/dunder attribute (handles string concatenation like
        # getattr(os, "sys" + "tem")).
        if isinstance(node, ast.Call):
            func_names = resolver.candidates(node.func)
            is_getattr = any(f in ("getattr", "builtins.getattr", "__builtins__.getattr") for f in func_names)
            if is_getattr and node.args:
                target = resolver.resolve(node.args[0])
                attr = literal_string(node.args[1]) if len(node.args) > 1 else None
                base = target.split(".")[0] if target else ""
                sensitive_target = bool(target) and (
                    target in dyn_modules
                    or base in dyn_modules
                    or target in ("__builtins__", "builtins.__dict__")
                )
                dangerous_attr = bool(attr) and (attr in dyn_names or attr.startswith("__"))
                if sensitive_target and (dangerous_attr or target in ("__builtins__",)):
                    rule = rules_by_id.get("PY-RCE-005") or {
                        "id": "PY-RCE-005",
                        "title": "Dynamic access to a sensitive attribute",
                        "severity": "high",
                        "cwe": "CWE-94",
                        "description": "getattr/setattr on builtins or an OS/code module can hide dangerous calls.",
                    }
                    shown = "getattr(%s, %r)" % (target, attr) if attr is not None else "getattr(%s, ...)" % target
                    add(rule, getattr(node, "lineno", 1), shown, rule.get("description"))

        if isinstance(node, (ast.Call, ast.Attribute, ast.Name)):
            candidates = resolver.candidates(node)
            if not candidates:
                continue
            for rule, patterns in calls_rules:
                cand, _pat = any_target_matches(candidates, patterns)
                if cand:
                    add(rule, getattr(node, "lineno", 1), cand)

    # 2. Regex signature rules over comment/string-stripped code.
    for rule, rx in compiled_rules:
        source = no_comments if rule.get("source") == "strings" else code_only
        count = 0
        for m in rx.finditer(source):
            if count >= MAX_MATCHES_PER_RULE:
                break
            text = m.group(0)
            line = source.count("\n", 0, m.start()) + 1
            add(rule, line, text)
            count += 1

    # 3. Combo rules (e.g. encoded payload + decode primitive + exec).
    for rule, patterns in compiled_combos:
        if not patterns:
            continue
        if all(rx.search(code_only) for rx in patterns):
            first = next((rx.search(code_only) for rx in patterns if rx.search(code_only)), None)
            line = code_only.count("\n", 0, first.start()) + 1 if first else 1
            add(rule, line, first.group(0) if first else "matched combo")

    findings.sort(key=lambda f: (f["line"], f["rule_id"]))
    return {
        "ok": len(findings) == 0 and parse_error == "",
        "scanner": "python-ast+rce-db",
        "db_version": db.get("version"),
        "rules_checked": len(compiled_rules) + len(compiled_combos) + sum(1 for r in rules if isinstance(r, dict) and r.get("calls")),
        "enforcement": enforcement,
        "block_rule_ids": block_rule_ids,
        "parse_error": parse_error,
        "findings": findings,
    }


def main():
    db_path, file_path = parse_args(sys.argv)
    db = load_db(db_path)
    src = read_source(file_path)
    emit(scan(db, src))


if __name__ == "__main__":
    main()
