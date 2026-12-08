"""A08 seeded-harness safety regressions.

These tests do not seed a journey or start FastAPI/Vite. They pin the two
review findings: the evidence directory can never resolve inside the checkout,
and a listening port is never adopted unless the spawned process group owns it.
"""

from __future__ import annotations

import importlib.util
import socket
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "a08_seeded_journey.py"
_SPEC = importlib.util.spec_from_file_location(
    "a08_seeded_journey_under_test", SCRIPT
)
assert _SPEC is not None and _SPEC.loader is not None
HARNESS = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = HARNESS
_SPEC.loader.exec_module(HARNESS)


def test_evidence_dir_inside_checkout_is_rejected_without_creating_it():
    target = HARNESS.REPO_ROOT / "a08-evidence-regression-must-not-exist"
    assert not target.exists()
    with pytest.raises(RuntimeError, match="outside the checkout"):
        HARNESS.resolve_evidence_dir(target)
    with pytest.raises(RuntimeError, match="outside the checkout"):
        HARNESS.run_journey(target, skip_playwright=True)
    assert not target.exists()


def test_symlink_resolved_into_checkout_is_rejected(tmp_path):
    link = tmp_path / "checkout-link"
    link.symlink_to(HARNESS.REPO_ROOT, target_is_directory=True)
    with pytest.raises(RuntimeError, match="outside the checkout"):
        HARNESS.resolve_evidence_dir(link / "a08-evidence")


def test_evidence_dir_that_contains_the_checkout_is_rejected():
    with pytest.raises(RuntimeError, match="must not contain the checkout"):
        HARNESS.resolve_evidence_dir(HARNESS.REPO_ROOT.parent)


def test_system_or_home_root_is_not_a_disposable_evidence_target():
    with pytest.raises(RuntimeError, match="disposable subdirectory"):
        HARNESS.resolve_evidence_dir(Path("/tmp"))


def test_disposable_subdirectory_outside_checkout_is_accepted(tmp_path):
    target = tmp_path / "a08-evidence"
    assert HARNESS.resolve_evidence_dir(target) == target.resolve()


def test_occupied_port_is_rejected_without_reuse():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        with pytest.raises(RuntimeError, match="occupied"):
            HARNESS._claim_port(port, "regression")


def test_listener_guard_accepts_a_socket_owned_by_the_spawned_group():
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    port = listener.getsockname()[1]
    process = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(10)"],
        pass_fds=(listener.fileno(),),
        start_new_session=True,
    )
    try:
        HARNESS._assert_listener_owned(process, port, "owned-regression", timeout=3)
    finally:
        HARNESS._stop_process(process, "owned-regression")
        listener.close()


def test_listener_guard_rejects_a_foreign_listener():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        process = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(10)"],
            start_new_session=True,
        )
        try:
            with pytest.raises(
                RuntimeError, match="listener ownership could not be proven"
            ):
                HARNESS._assert_listener_owned(
                    process, port, "foreign-regression", timeout=0.8
                )
        finally:
            HARNESS._stop_process(process, "foreign-regression")
