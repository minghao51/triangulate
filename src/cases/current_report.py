"""Read-only current-report access for the HTTP reader (A07 Part B).

A small mixin for :class:`~src.cases.service.TopicCaseService` so the current
report preview/download reuse the frozen artifact reader instead of a second
containment policy. No method here writes, creates, repairs or republishes
anything; each opens and closes its own session exactly like the other readers.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from src.cases.artifact_reader import (
    ArtifactDownload,
    read_current_report_artifact as _read_current_report_artifact,
    read_current_report_document as _read_current_report_document,
)
from src.storage import get_database


class CurrentReportReader:
    """Current-report identity, preview bytes and one checked artifact."""

    #: Populated by ``TopicCaseService.__init__``; declared for typing only.
    output_root: Path

    def get_current_report(self, case_id: str) -> dict[str, Any] | None:
        """Current report identity plus bounded, proven preview bytes.

        Read-only: the preview is read through the frozen artifact reader and
        never from the stored path directly. A legacy path-only record leaves
        the preview content ``None`` instead of serving unproven bytes.
        """
        session = get_database().get_session_sync()
        try:
            return _read_current_report_document(
                session,
                case_id=case_id,
                output_root=self.output_root,
                cwd=Path.cwd(),
            )
        finally:
            session.close()

    def read_current_report_artifact(
        self, case_id: str, artifact_type: str
    ) -> tuple[ArtifactDownload, str, str] | None:
        """Checked bytes of the current report artifact of one proven kind."""
        session = get_database().get_session_sync()
        try:
            return _read_current_report_artifact(
                session,
                case_id=case_id,
                artifact_type=artifact_type,
                output_root=self.output_root,
                cwd=Path.cwd(),
            )
        finally:
            session.close()
