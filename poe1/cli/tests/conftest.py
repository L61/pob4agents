# SPDX-License-Identifier: GPL-3.0-or-later
from __future__ import annotations

import atexit
import os
import shutil
import tempfile
from collections import Counter
from collections.abc import Generator

import pytest
from engine_paths import find_engine_data, find_runnable_engine

from pob_cli import cli_trade
from pob_cli.guardrails import reset_cli_warnings

# A plain `pytest` run must not write into the developer's real runtime dir: CLI tests write
# runtime state and build caches there. check.py already isolates both; do the same here when
# the caller has not, with one cache for the whole session.
if not os.environ.get("POB_RUNTIME_DIR", "").strip():
    _runtime = tempfile.mkdtemp(prefix="pob_tests_rt_")
    atexit.register(shutil.rmtree, _runtime, ignore_errors=True)
    os.environ["POB_RUNTIME_DIR"] = _runtime
    os.environ.setdefault("POB_CACHE_DIR", os.path.join(_runtime, "cache"))

# Real-engine tests also drive the CLI, which resolves its engine on its own. Point that lookup
# at the engine found for this checkout; tests that check the lookup order clear POB_ROOT themselves.
if not os.environ.get("POB_ROOT", "").strip():
    _engine = find_runnable_engine() or find_engine_data()
    if _engine is not None:
        os.environ["POB_ROOT"] = str(_engine)


@pytest.fixture(autouse=True)
def _no_live_currency_rates(monkeypatch: pytest.MonkeyPatch) -> None:
    """`trade search` looks up currency rates online; tests must stay offline and TLS warnings clean."""
    reset_cli_warnings()
    monkeypatch.setattr(cli_trade, "_chaos_rates", lambda *_a, **_kw: {"chaos": 1.0})


# A test belongs to one tier. Most tests use synthetic builds, fakes or loopback services.
_TIERS = {
    "unit": "controlled tests with fixtures, fakes or local transports (default)",
    "engine": "starts or connects to a real PoE1 engine worker",
    "engine_data": "reads installed PoE1 tables or dictionaries without a running engine",
    "lua": "runs isolated Lua code with the platform runtime",
    "legacy_data": "checks the archived PobTools snapshot",
    "e2e": "runs the CLI, daemon and engine as separate processes",
    "external": "requires a live external service",
}


_RESULTS = pytest.StashKey[dict[str, tuple[str, str]]]()
_TIER = pytest.StashKey[str]()


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption("--require-no-skips", action="store_true", help="Fail an incomplete validation run.")


def pytest_configure(config: pytest.Config) -> None:
    config.stash[_RESULTS] = {}
    for name, description in _TIERS.items():
        config.addinivalue_line("markers", f"{name}: {description}")


@pytest.hookimpl(tryfirst=True)
def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Assign the default before pytest evaluates the caller's -m expression."""
    for item in items:
        tiers = {mark.name for mark in item.iter_markers() if mark.name in _TIERS}
        if len(tiers) > 1:
            raise pytest.UsageError(f"{item.nodeid} has conflicting test tiers {sorted(tiers)}")
        if not tiers:
            item.add_marker("unit")
        item.stash[_TIER] = next(iter(tiers), "unit")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item: pytest.Item) -> Generator[None, pytest.TestReport, pytest.TestReport]:
    report = yield
    # Setup skips and teardown errors matter. Count a case once, even if several phases report it.
    if report.when == "call" or not report.passed:
        results = item.config.stash[_RESULTS]
        previous = results.get(item.nodeid)
        if previous is None or previous[1] != "failed":
            results[item.nodeid] = (item.stash[_TIER], report.outcome)
    return report


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    results = session.config.stash[_RESULTS]
    if not results:
        return
    counts = Counter(results.values())
    reporter = session.config.pluginmanager.getplugin("terminalreporter")
    if reporter is not None:
        reporter.write_line("")
        reporter.write_sep("-", "test tiers")
        for tier in _TIERS:
            passed, failed, skipped = (counts[tier, outcome] for outcome in ("passed", "failed", "skipped"))
            if passed + failed + skipped:
                reporter.write_line(f"{tier}  pass={passed}  fail={failed}  skipped={skipped}")
    if exitstatus == pytest.ExitCode.OK and session.config.getoption("--require-no-skips"):
        if any(outcome == "skipped" for _, outcome in results.values()):
            session.exitstatus = pytest.ExitCode.TESTS_FAILED
            if reporter is not None:
                reporter.write_line("Selected validation is incomplete (--require-no-skips).")
