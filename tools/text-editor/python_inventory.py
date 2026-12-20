"""Find likely user-facing Python strings without executing application code."""

import ast
import hashlib
import json
from pathlib import Path
import re
import sys


FIELDS = {"alt", "body", "description", "detail", "error", "label", "message", "reason", "text", "title"}


def scan(filename, root):
    with filename.open(encoding="utf-8", newline="") as file:
        source = file.read()
    bom = 1 if source.startswith("\ufeff") else 0
    parsed_source = source[bom:]
    tree = ast.parse(parsed_source, filename=str(filename))
    result = []
    seen = set()
    lines = parsed_source.splitlines(keepends=True)
    source_hash = hashlib.sha256(source.encode("utf-8")).hexdigest()

    def offset(line_number, byte_column):
        prefix = "".join(lines[:line_number - 1])
        segment = lines[line_number - 1].encode("utf-8")[:byte_column].decode("utf-8")
        return bom + len((prefix + segment).encode("utf-16-le")) // 2

    imported = any(
        isinstance(node, ast.ImportFrom) and node.module == "backend.app.localisation" and
        any(alias.name == "site_text" and alias.asname == "__dlns_site_text" for alias in node.names)
        for node in tree.body
    )
    safe_import = imported or "__dlns_site_text" not in source
    insertion_line = 0
    if lines and lines[0].startswith("#!"):
        insertion_line = 1
    for index in range(min(2, len(lines))):
        if "coding" in lines[index] and lines[index].lstrip().startswith("#"):
            insertion_line = index + 1
    body = iter(tree.body)
    first = next(body, None)
    if (isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant)
            and isinstance(first.value.value, str)):
        insertion_line = first.end_lineno
        first = next(body, None)
    while isinstance(first, ast.ImportFrom) and first.module == "__future__":
        insertion_line = first.end_lineno
        first = next(body, None)
    import_offset = bom + len("".join(lines[:insertion_line]).encode("utf-16-le")) // 2

    docstrings = {
        id(node.body[0].value)
        for node in ast.walk(tree)
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
        and node.body and isinstance(node.body[0], ast.Expr)
        and isinstance(node.body[0].value, ast.Constant)
        and isinstance(node.body[0].value.value, str)
    }

    def add(node, allow_migration=True):
        template_parts = None
        template_expressions = None
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            text = node.value
            kind = "Python response text"
        elif isinstance(node, ast.JoinedStr):
            template_parts = [""]
            template_expressions = []
            for part in node.values:
                if isinstance(part, ast.Constant) and isinstance(part.value, str):
                    template_parts[-1] += part.value
                elif isinstance(part, ast.FormattedValue):
                    template_expressions.append(ast.unparse(ast.JoinedStr(values=[part])))
                    template_parts.append("")
                else:
                    template_parts = None
                    break
            valid = (template_parts is not None and template_expressions and
                     not any(re.search(r"\{\{value\d+\}\}", part) for part in template_parts))
            if valid:
                text = "".join(
                    (f"{{{{value{index}}}}}" if index else "") + part
                    for index, part in enumerate(template_parts)
                )
            else:
                text = ast.get_source_segment(parsed_source, node) or ""
            kind = "Dynamic Python text"
        else:
            return
        if not text or not any(char.isalpha() for char in text):
            return
        position = (node.lineno, node.col_offset, text)
        if position in seen:
            return
        seen.add(position)
        item = {
            "type": "source",
            "file": filename.relative_to(root).as_posix(),
            "line": node.lineno,
            "text": text,
            "kind": kind,
            "migratable": (allow_migration and (isinstance(node, ast.Constant) or
                            (isinstance(node, ast.JoinedStr) and valid)) and safe_import and
                           offset(node.lineno, node.col_offset) >= import_offset),
            "start": offset(node.lineno, node.col_offset),
            "end": offset(node.end_lineno, node.end_col_offset),
            "sourceHash": source_hash,
            "pythonImportOffset": import_offset,
            "pythonHasImport": imported,
        }
        if isinstance(node, ast.JoinedStr) and valid:
            item["templateParts"] = template_parts
            item["templateExpressions"] = template_expressions
        result.append(item)

    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            for key, value in zip(node.keys, node.values):
                if isinstance(key, ast.Constant) and key.value in FIELDS:
                    add(value)
        elif isinstance(node, ast.Call):
            name = node.func.id if isinstance(node.func, ast.Name) else (
                node.func.attr if isinstance(node.func, ast.Attribute) else ""
            )
            if name in {"flash", "abort"}:
                for arg in node.args:
                    add(arg)
            for keyword in node.keywords:
                if keyword.arg in FIELDS:
                    add(keyword.value)
        elif isinstance(node, ast.Return):
            add(node.value)
        elif (isinstance(node, ast.Constant) and isinstance(node.value, str) and
              id(node) not in docstrings and len(node.value) <= 500 and
              re.search(r"[A-Za-z]\s+[A-Za-z]", node.value) and
              not re.match(r"\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|WITH)\b", node.value, re.I)):
            add(node, allow_migration=False)
    return result


def main(root):
    items = []
    warnings = []
    directory = root / "backend" / "app"
    if directory.exists():
        for filename in directory.rglob("*.py"):
            if filename.is_symlink() or "__pycache__" in filename.parts:
                continue
            try:
                items.extend(scan(filename, root))
            except (OSError, UnicodeError, SyntaxError) as error:
                warnings.append(f"{filename.relative_to(root)}: {error}")
    print(json.dumps({"items": items, "warnings": warnings}))


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
