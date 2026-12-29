# SPDX-License-Identifier: GPL-3.0-or-later
"""The offline gate must use pytest's counts, independent of terminal output."""

from __future__ import annotations

import runpy
import subprocess
from pathlib import Path

import pytest


@pytest.fixture
def check_gate(monkeypatch: pytest.MonkeyPatch):
    scripts = Path(__file__).resolve().parents[1] / "scripts"
    monkeypatch.syspath_prepend(str(scripts))
    return runpy.run_path(str(scripts / "check.py"))["run_isolated_pytest"]


def test_tier_totals_cannot_hide_skips(check_gate, tmp_path: Path) -> None:
    tests = tmp_path / "tests"
    tests.mkdir()
    (tests / "conftest.py").write_text(
        "def pytest_sessionfinish(session):\n"
        "    reporter = session.config.pluginmanager.getplugin('terminalreporter')\n"
        "    reporter.write_line('unit  pass=1  fail=0  skipped=1')\n",
        encoding="utf-8",
    )
    (tests / "test_counts.py").write_text(
        "import pytest\ndef test_ok(): pass\ndef test_skip(): pytest.skip('no engine')\n",
        encoding="utf-8",
    )

    ok, output = check_gate(tmp_path, min_passed=1, max_skipped=0)

    assert not ok
    assert "passed=1, failed=0, skipped=1, errors=0" in output


def test_missing_pytest_report_cannot_pass(check_gate, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def missing_report(cmd, **kwargs):
        return subprocess.CompletedProcess(cmd, 0, "999 passed, 0 skipped", "")

    monkeypatch.setattr(subprocess, "run", missing_report)
    ok, output = check_gate(tmp_path, min_passed=1, max_skipped=0)
    assert not ok
    assert "pytest report" in output
