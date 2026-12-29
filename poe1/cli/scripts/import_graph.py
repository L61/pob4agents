# SPDX-License-Identifier: GPL-3.0-or-later
"""Resolve source imports statically, without importing the CLI or booting its engine."""

from __future__ import annotations

import ast
from collections.abc import Iterable, Iterator
from importlib.util import resolve_name
from pathlib import Path

ImportNode = ast.Import | ast.ImportFrom


def runtime_imports(tree: ast.Module, *, eager_only: bool = False) -> Iterator[ImportNode]:
    """Class bodies execute at import time. Function bodies count only for the layer check."""

    def visit(node: ast.AST) -> Iterator[ImportNode]:
        if eager_only and isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            return
        if isinstance(node, ast.If):
            negated = isinstance(node.test, ast.UnaryOp) and isinstance(node.test.op, ast.Not)
            test = node.test.operand if isinstance(node.test, ast.UnaryOp) and negated else node.test
            if (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
                isinstance(test, ast.Attribute) and test.attr == "TYPE_CHECKING"
            ):
                for stmt in node.body if negated else node.orelse:
                    yield from visit(stmt)
                return
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            yield node
            return
        for child in ast.iter_child_nodes(node):
            yield from visit(child)

    yield from visit(tree)


def find_cycles(graph: dict[str, set[str]]) -> list[list[str]]:
    visited: set[str] = set()
    in_stack: list[str] = []
    in_stack_set: set[str] = set()
    cycles: list[list[str]] = []

    def _dfs(node: str) -> None:
        visited.add(node)
        in_stack.append(node)
        in_stack_set.add(node)
        for nxt in sorted(graph.get(node, ())):
            if nxt in in_stack_set:
                idx = in_stack.index(nxt)
                cycles.append([*in_stack[idx:], nxt])
            elif nxt not in visited:
                _dfs(nxt)
        in_stack.pop()
        in_stack_set.remove(node)

    for node in sorted(graph):
        if node not in visited:
            _dfs(node)
    return cycles


def module_name(rel: Path) -> str:
    path = rel.parent if rel.name == "__init__.py" else rel.with_suffix("")
    return ".".join(("pob_cli", *path.parts))


class FileImports:
    """Each edge points to a concrete source file, even inside a single package."""

    def __init__(self, files: Iterable[Path]) -> None:
        self.files = {module_name(rel): rel.as_posix() for rel in files}
        self.edges: dict[str, set[str]] = {}
        self.sites: dict[tuple[str, str], int] = {}

    def _targets(self, rel: Path, node: ImportNode) -> Iterator[str]:
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name
            return
        package = ".".join(("pob_cli", *rel.parent.parts))
        try:
            base = resolve_name("." * node.level + (node.module or ""), package)
        except ImportError:
            return
        for alias in node.names:
            # "from . import sibling" names the submodule when it exists. A symbol
            # re-exported by the package instead points to its __init__.py.
            child = f"{base}.{alias.name}"
            yield child if child in self.files else base

    def add(self, rel: Path, nodes: Iterable[ImportNode]) -> None:
        origin = module_name(rel)
        for node in nodes:
            for target in self._targets(rel, node):
                if target in self.files:
                    self.edges.setdefault(origin, set()).add(target)
                    self.sites.setdefault((origin, target), node.lineno)

    def cycles(self) -> Iterator[tuple[str, int, str]]:
        for cycle in find_cycles(self.edges):
            line = self.sites[cycle[0], cycle[1]]
            yield self.files[cycle[0]], line, " -> ".join(self.files[name] for name in cycle)
