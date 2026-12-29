# SPDX-License-Identifier: GPL-3.0-or-later
"""A build loaded from a URL or profile is fetched again once the read cache stops trusting its address."""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

import pytest

import pob_cli.analyzer as analyzer_mod
import pob_cli.daemon as daemon_mod
import pob_cli.snapshot as snapshot_mod
from pob_cli.daemon.read_cache import (
    LIVE_SOURCE_RELOAD_AFTER_SEC,
    SlotReadCache,
    compute_source_hash,
    is_live_source,
)
from pob_cli.snapshot import history_of

PROFILE_URL = "https://www.pathofexile.com/account/view-profile/Someone-1234/characters"


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class _StubWorker:
    def __init__(self, slot_name: str = "main", pob_dir: Path | None = None, runtime_dir: Path | None = None) -> None:
        self.slot_name = slot_name
        self.pob_root = pob_dir
        self.runtime_dir = runtime_dir
        self.generation = 1
        self.last_active_ts = time.time()
        self.last_good_code: str | None = None
        self.lock = threading.RLock()

    def is_alive(self) -> bool:
        return True

    def start(self) -> None:
        pass

    def stop(self) -> None:
        pass

    def ensure_alive(self) -> None:
        pass

    def call(self, _method: str, _params: dict[str, Any] | None = None, **_: Any) -> dict[str, Any]:
        return {"ok": True}


@pytest.mark.parametrize(
    ("params", "live"),
    [
        ({"source": PROFILE_URL, "char_name": "Zed"}, True),
        ({"source": "https://pobb.in/abc123"}, True),
        ({"source": "SomeAccount", "realm": "pc", "char_name": "Zed"}, True),
        ({"realm": "cn", "char_name": "Zed"}, True),
        # The account form of `pob profile`: no URL, no realm, still an address.
        ({"source": "Someone#1234", "char_name": "Zed"}, True),
        ({"source": "Someone#1234"}, False),
        ({"source": "eNrtVVtv2jAU"}, False),
        ({"source": "<PathOfBuilding></PathOfBuilding>"}, False),
        ({"xml_code": "eNrtVVtv2jAU"}, False),
        # The CLI turns a build file into `xml_code`; a URL sent along with it is not what was loaded.
        ({"xml_code": "eNrtVVtv2jAU", "source": PROFILE_URL}, False),
        ({}, False),
    ],
)
def test_only_addresses_count_as_live_sources(params: dict[str, Any], live: bool) -> None:
    assert is_live_source(params) is live


def test_an_account_is_hashed_with_the_character_it_names() -> None:
    zed = compute_source_hash({"source": "Someone#1234", "char_name": "Zed"})
    amy = compute_source_hash({"source": "Someone#1234", "char_name": "Amy"})
    assert zed != amy
    assert zed == compute_source_hash({"source": " Someone#1234 ", "char_name": "Zed"})


def test_a_live_source_stops_matching_after_the_reload_window() -> None:
    clock = _Clock()
    cache = SlotReadCache(clock=clock)
    url_hash = compute_source_hash({"source": PROFILE_URL, "char_name": "Zed"})
    code_hash = compute_source_hash({"xml_code": "eNrtVVtv2jAU"})

    cache.record_slot_load("main", 3, url_hash, {"importNotes": ["n"]}, live=True)
    cache.record_slot_load("ref", 7, code_hash)

    clock.now += LIVE_SOURCE_RELOAD_AFTER_SEC
    assert cache.matching_slot_load("main", 3, True, url_hash) == {"importNotes": ["n"]}

    clock.now += 1.0
    assert cache.matching_slot_load("main", 3, True, url_hash) is None
    # A build identified by its content cannot change behind its hash, so it never expires.
    clock.now += 10 * LIVE_SOURCE_RELOAD_AFTER_SEC
    assert cache.matching_slot_load("ref", 7, True, code_hash) == {}


def test_diagnose_of_a_profile_url_refetches_after_the_window(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    eng = tmp_path / "eng"
    (eng / "PoE1").mkdir(parents=True)
    monkeypatch.setattr(daemon_mod, "BridgeWorker", _StubWorker)
    mgr = daemon_mod.DaemonManager(
        pob_dir=eng, token="tok", runtime_dir=tmp_path / "rt", offline=True, skip_update_check=True
    )
    clock = _Clock()
    mgr._read_cache = SlotReadCache(clock=clock)

    gear = ["old ring"]
    loads: list[str] = []

    def _fake_load(w: Any, *, source: str | None = None, **_: Any) -> dict[str, Any]:
        loads.append(str(source))
        history_of(w).load_build(f"CODE:{gear[0]}", "profile")
        return {"character": {"name": "Zed"}}

    def _fake_diagnose(w: Any, **_: Any) -> dict[str, Any]:
        return {"gear": str(w.last_good_code)}

    monkeypatch.setattr(snapshot_mod, "load_build", _fake_load)
    monkeypatch.setattr(analyzer_mod, "diagnose_build", _fake_diagnose)
    params = {"target": "main", "source": PROFILE_URL, "char_name": "Zed", "no_rank": True}

    first = mgr.dispatch("diagnose", dict(params))
    assert first["gear"] == "CODE:old ring" and "cached" not in first

    # The player swaps a ring. An immediate repeat is an agent loop: no refetch, the cached answer.
    gear[0] = "new ring"
    clock.now += 5.0
    repeat = mgr.dispatch("diagnose", dict(params))
    assert loads == [PROFILE_URL] and repeat["cached"] is True and repeat["gear"] == "CODE:old ring"

    # Later the same command must show the character as it is now.
    clock.now += LIVE_SOURCE_RELOAD_AFTER_SEC + 1.0
    later = mgr.dispatch("diagnose", dict(params))
    assert loads == [PROFILE_URL, PROFILE_URL]
    assert later["gear"] == "CODE:new ring" and "cached" not in later
    assert later["rev"] == first["rev"] + 1

    # `pob load` of the same URL always fetches, and restarts the window.
    mgr.dispatch("load", {"target": "main", "source": PROFILE_URL, "char_name": "Zed"})
    assert len(loads) == 3
    clock.now += 5.0
    after_load = mgr.dispatch("diagnose", dict(params))
    assert len(loads) == 3 and "cached" not in after_load


@pytest.mark.parametrize("source_first", [False, True])
def test_diagnosis_reuses_analysis_but_projects_load_metadata_per_request(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, source_first: bool
) -> None:
    (tmp_path / "eng" / "PoE1").mkdir(parents=True)
    monkeypatch.setattr(daemon_mod, "BridgeWorker", _StubWorker)
    mgr = daemon_mod.DaemonManager(
        pob_dir=tmp_path / "eng", runtime_dir=tmp_path / "rt", offline=True, skip_update_check=True
    )
    calls = []
    meta = {
        "character": {"name": "Zed"},
        "importNotes": ["profile note"],
        "translateWarnings": ["unknown modifier"],
        "rawHashesCount": 12,
        "rawHashesExCount": 0,
    }

    def load(worker: _StubWorker, **_: Any) -> dict[str, Any]:
        calls.append("load")
        history_of(worker).load_build("BUILD_ALPHA", "profile")
        return dict(meta)

    def diagnose(worker: _StubWorker, **_: Any) -> dict[str, Any]:
        calls.append("diagnose")
        return {"build": worker.last_good_code}

    monkeypatch.setattr(snapshot_mod, "load_build", load)
    monkeypatch.setattr(analyzer_mod, "diagnose_build", diagnose)
    source = {"source": PROFILE_URL, "char_name": "Zed"}
    expected = {**meta, "sourceHash": mgr.dispatch("load", source)["sourceHash"]}
    for i, with_source in enumerate((source_first, not source_first, True, False)):
        params = {**source, "section": "summary"} if with_source else {"section": "items"}
        reply = mgr.dispatch("diagnose", params)
        assert reply["rev"] == 1 and reply["build"] == "BUILD_ALPHA"
        assert reply.get("cached", False) is (i > 0)
        assert {k: reply[k] for k in expected if k in reply} == (expected if with_source else {})
        if with_source:
            reply["character"]["name"] = "changed by caller"
    assert calls == ["load", "diagnose"]


def test_cached_map_regex_source_hash_is_specific_to_request(tmp_path: Path) -> None:
    cache = SlotReadCache()
    worker = _StubWorker(runtime_dir=tmp_path)
    history_of(worker).load_build("BUILD_ALPHA", "profile")
    rev = history_of(worker).rev
    params = {"source": PROFILE_URL}
    src_hash = compute_source_hash(params)
    cache.record_slot_load("main", rev, src_hash, {"importNotes": ["private to diagnose"]})
    cache.store_slot_read("main", worker, "en", "map_regex", params, {"sourceHash": src_hash})
    _, plain = cache.check_slot_read("main", worker, "en", "map_regex", {})
    assert plain is not None and "sourceHash" not in plain
    _, sourced = cache.check_slot_read("main", worker, "en", "map_regex", params)
    assert sourced is not None and sourced["sourceHash"] == src_hash and "importNotes" not in sourced


def test_map_regex_and_diagnose_load_the_same_selected_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import pob_cli.map_regex as map_regex

    (tmp_path / "eng" / "PoE1").mkdir(parents=True)
    monkeypatch.setattr(daemon_mod, "BridgeWorker", _StubWorker)
    monkeypatch.setattr(_StubWorker, "caps", {"mapRegexProbe": True}, raising=False)
    monkeypatch.setattr(map_regex, "load_corpus", lambda *_args, **_kw: {})
    monkeypatch.setattr(map_regex, "build_map_regex_result", lambda *_args, **_kw: {"ok": True})
    mgr = daemon_mod.DaemonManager(
        pob_dir=tmp_path / "eng", runtime_dir=tmp_path / "rt", offline=True, skip_update_check=True
    )
    loads = []

    def load(worker: _StubWorker, **kwargs: Any) -> dict[str, Any]:
        loads.append(kwargs)
        selected = str(kwargs.get("skill_set") or "default")
        history_of(worker).load_build(f"BUILD_{selected}", "source")
        return {"importNotes": [selected]}

    monkeypatch.setattr(snapshot_mod, "load_build", load)
    monkeypatch.setattr(analyzer_mod, "diagnose_build", lambda worker, **_kw: {"build": worker.last_good_code})
    source = {"source": "BUILD", "stage": "maps", "spec": "2", "item_set": "4", "skill_set": "3"}
    first = mgr.dispatch("map_regex", source)
    diagnosis = mgr.dispatch("diagnose", source)
    assert diagnosis["build"] == "BUILD_3"
    assert diagnosis["importNotes"] == ["3"]
    assert diagnosis["sourceHash"] == first["sourceHash"]
    assert len(loads) == 1 and source.items() <= loads[0].items()
    changed = mgr.dispatch("map_regex", {**source, "skill_set": "1"})
    assert changed["sourceHash"] != first["sourceHash"]
    assert changed["rev"] == first["rev"] + 1 and len(loads) == 2
    assert mgr.dispatch("diagnose", {})["build"] == "BUILD_1"
