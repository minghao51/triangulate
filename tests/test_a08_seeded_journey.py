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
import tempfile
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


@pytest.mark.parametrize(
    ("target_kind", "expected_match"),
    [
        ("inside_checkout", "outside the checkout"),
        ("symlink_into_checkout", "outside the checkout"),
        ("contains_checkout", "must not contain the checkout"),
    ],
)
def test_evidence_dir_guards_reject_unsafe_targets(
    tmp_path, target_kind, expected_match
):
    if target_kind == "inside_checkout":
        target = HARNESS.REPO_ROOT / "a08-evidence-regression-must-not-exist"
        assert not target.exists()
    elif target_kind == "symlink_into_checkout":
        link = tmp_path / "checkout-link"
        link.symlink_to(HARNESS.REPO_ROOT, target_is_directory=True)
        target = link / "a08-evidence"
    else:
        target = HARNESS.REPO_ROOT.parent

    with pytest.raises(RuntimeError, match=expected_match):
        HARNESS.resolve_evidence_dir(target)

    if target_kind == "inside_checkout":
        with pytest.raises(RuntimeError, match="outside the checkout"):
            HARNESS.run_journey(target, skip_playwright=True)
        assert not target.exists()


def test_system_or_home_root_is_not_a_disposable_evidence_target():
    with pytest.raises(RuntimeError, match="disposable subdirectory"):
        HARNESS.resolve_evidence_dir(Path(tempfile.gettempdir()))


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
