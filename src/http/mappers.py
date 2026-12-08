"""Mapping helpers from case service payloads to HTTP DTOs."""

from __future__ import annotations

from typing import Any

from src.storage import TopicCase
from src.storage.models import verification_status_value

from .schemas import (
    AnalysisObservationDTO,
    ArbiterReasoningDTO,
    AutomationMode,
    CaseBanner,
    CaseCounts,
    CaseDetailResponse,
    ClaimsOverviewResponse,
    CaseListItem,
    CaseTabs,
    CaptureSummaryDTO,
    CaptureWindowDTO,
    CitationDTO,
    ClaimCountsDTO,
    ComparisonAnalysisScopeDTO,
    ComparisonClaimSideDTO,
    ComparisonClaimsPageDTO,
    ComparisonContradictionDTO,
    ComparisonCoverageDTO,
    ComparisonDependencyDTO,
    ComparisonDTO,
    ComparisonPassageDTO,
    ComparisonPolicyDTO,
    ComparisonRowDTO,
    ComparisonSideDTO,
    ClaimDTO,
    ClaimDetailDTO,
    ClaimEvidenceLinkDTO,
    EvidenceClaimReferenceDTO,
    EvidenceArtifactDTO,
    EvidenceDTO,
    EvidenceDetailDTO,
    EvidenceLineageDTO,
    EvidenceSourceDTO,
    EvidenceVerificationCheckDTO,
    ExceptionDTO,
    ReviewAnnotationDTO,
    ReviewAuditEntryDTO,
    ReviewActivityDTO,
    NarrativeDTO,
    OsintArtifactDTO,
    PartyConsensusDTO,
    PartyDTO,
    PipelineCountsDTO,
    PipelineDurationDTO,
    PipelineObservedDTO,
    PipelinePageDTO,
    PipelinePointerDTO,
    PipelineStatusDTO,
    ReportDTO,
    RunHistoryItemDTO,
    StageAttemptSummaryDTO,
    PublisherCountDTO,
    SourceDependencyGroupDTO,
    SourceMemberDTO,
    SourcePolicyDTO,
    SourceStanceBreakdown,
    SourceSummaryDTO,
    SearchAppliedFiltersDTO,
    SearchResponseDTO,
    SearchResultItemDTO,
    TaxonomyDTO,
    TimelineEventDTO,
    WorkflowCheckpointDTO,
    WorkflowDiagnosticsDTO,
    AgentOutputDTO,
    EvaluationResultDTO,
    EvaluationSummaryDTO,
    MonitoringSummaryDTO,
    ChangeItemDTO,
    InvestigationRunDTO,
    InvestigationRunDetailDTO,
    InvestigationRunListDTO,
    ArtifactDescriptorDTO,
    RunChangesDTO,
    SnapshotComparisonDTO,
    SnapshotComparisonItemDTO,
    SnapshotComparisonItemRefsDTO,
    SnapshotComparisonRefDTO,
    SnapshotComparisonSideDTO,
    SnapshotSummaryDTO,
    SnapshotLiveStateDTO,
)


STATUS_MAP = {
    "DISCOVERING": "discovering",
    "PROCESSING": "processing",
    "INVESTIGATING": "investigating",
    "REVIEW_READY": "review ready",
    "APPROVED": "approved",
    "REJECTED": "rejected",
    "MONITORING": "monitoring",
    "FAILED": "failed",
}
VERIFICATION_MAP = {
    "CONFIRMED": "confirmed",
    "PROBABLE": "probable",
    "ALLEGED": "alleged",
    "CONTESTED": "contested",
    "DEBUNKED": "debunked",
    "UNVERIFIED": "unknown",
}
AUTOMATION_MAP = {
    "autonomous": "autonomous",
    "blocked": "blocked",
    "safe": "safe",
    "exceptions_only": "safe",
}
POSITION_MAP = {
    "SUPPORTS": "for",
    "CONTESTS": "against",
    "NEUTRAL": "neutral",
    "MIXED": "mixed",
}
RUN_STATUS_MAP = {
    "COMPLETED": "success",
    "FAILED": "error",
    "RUNNING": "running",
    "PENDING": "pending",
    "SKIPPED": "skipped",
}


def _count_open_exceptions(items: list[dict[str, Any]]) -> int:
    return sum(
        1
        for item in items
        if not bool(item.get("resolved_at") or item.get("resolvedAt"))
        and item.get("status", "open") != "resolved"
    )


def _map_status(value: str | None) -> str:
    return STATUS_MAP.get((value or "").upper(), "processing")


def _runtime(value: Any) -> Any:
    """Return a plain runtime value at a static-typing boundary.

    The storage models declare classic ``Column[...]`` descriptors and this module
    projects untyped dicts onto ``Literal``-typed DTO fields. At runtime these are
    ordinary values, so narrowing here keeps the DTO contract strict instead of
    widening it or suppressing the checker.
    """
    return value


def _map_verification_status(value: str | None) -> str:
    return VERIFICATION_MAP.get((verification_status_value(value) or "").upper(), "unknown")


def _raw_verification_status(value: str | None) -> str | None:
    """Return the stored status text only when it is outside the recorded set.

    ``verificationStatus`` keeps its existing mapping (``unknown`` for anything
    unrecognised). The raw text rides beside it so a legacy/out-of-enum stored
    value is visible to the reader instead of being collapsed into ``unknown``.
    """
    text = verification_status_value(value)
    if not isinstance(text, str) or text.upper() in VERIFICATION_MAP:
        return None
    return text


def _map_automation(value: str | None) -> AutomationMode:
    return _runtime(AUTOMATION_MAP.get((value or "").lower(), "safe"))


def _map_exception(item: dict[str, Any]) -> ExceptionDTO:
    is_open = not (
        bool(item.get("resolved_at") or item.get("resolvedAt"))
        or item.get("status", "open") == "resolved"
    )
    return ExceptionDTO(
        id=item.get("id") or f"exception-{item.get('type', 'unknown')}",
        type=item.get("type", "unknown"),
        message=item.get("message", ""),
        severity=item.get("severity", "medium"),
        status=item.get("status", "open"),
        recommendedAction=item.get("recommended_action")
        or item.get("recommendedAction")
        or "Review and resolve before proceeding.",
        isOpen=is_open,
    )


def map_review_activity(payload: dict[str, Any]) -> ReviewActivityDTO:
    return ReviewActivityDTO(
        annotations=[
            ReviewAnnotationDTO(
                id=item["id"],
                targetType=item.get("target_type", "case"),
                targetId=item.get("target_id", ""),
                annotationType=item.get("annotation_type", "comment"),
                author=item.get("author", "operator"),
                content=item.get("content", ""),
                metadata=item.get("metadata", {}),
                createdAt=item.get("created_at"),
            )
            for item in payload.get("annotations", [])
        ],
        auditEntries=[
            ReviewAuditEntryDTO(
                id=item["id"],
                actionType=item.get("action_type", "unknown"),
                targetType=item.get("target_type", "case"),
                targetId=item.get("target_id", ""),
                actor=item.get("actor", "operator"),
                rationale=item.get("rationale"),
                metadata=item.get("metadata", {}),
                createdAt=item.get("created_at"),
            )
            for item in payload.get("audit_entries", [])
        ],
    )


def map_evaluation_summary(payload: dict[str, Any]) -> EvaluationSummaryDTO:
    def map_result(item: dict[str, Any]) -> EvaluationResultDTO:
        return EvaluationResultDTO(
            id=item["id"],
            status=item.get("status", "completed"),
            evaluationKind=item.get("evaluation_kind", "case_quality"),
            summary=item.get("summary", {}),
            metrics=item.get("metrics", {}),
            createdAt=item.get("created_at"),
        )

    latest = payload.get("latest")
    return EvaluationSummaryDTO(
        latest=map_result(latest) if latest else None,
        history=[map_result(item) for item in payload.get("history", [])],
    )


def map_monitoring_summary(payload: dict[str, Any]) -> MonitoringSummaryDTO:
    return MonitoringSummaryDTO(
        cases=payload.get("cases", {}),
        review=payload.get("review", {}),
        pipeline=payload.get("pipeline", {}),
        intake=payload.get("intake", {}),
        evaluation=payload.get("evaluation", {}),
    )


def _map_case_counts(article_count: int, event_count: int, review_items: int) -> CaseCounts:
    return CaseCounts(
        articles=article_count or 0,
        events=event_count or 0,
        reviewItems=review_items or 0,
    )


def map_case_list_item(case: TopicCase) -> CaseListItem:
    metadata = case.metadata_json or {}
    exceptions = metadata.get("exception_queue", [])
    updated_at = _runtime(case.updated_at)
    return CaseListItem(
        id=_runtime(case.id),
        query=_runtime(case.query),
        conflictDomain=_runtime(case.conflict or "Unspecified"),
        status=_runtime(_map_status(getattr(case.status, "value", None))),
        stage=_runtime(getattr(case.current_stage, "value", None) or "BOOTSTRAP"),
        counts=_map_case_counts(
            _runtime(case.article_count),
            _runtime(case.event_count),
            _runtime(case.open_review_items),
        ),
        reportPath=_runtime(case.report_path),
        automationMode=_map_automation(_runtime(case.routing_mode)),
        hasNewMaterial=bool(metadata.get("last_retrieve_changed", False)),
        openExceptionsCount=_count_open_exceptions(exceptions),
        lastUpdated=updated_at.isoformat() if updated_at else None,
    )


def _map_case_banner(detail: dict[str, Any]) -> CaseBanner:
    case = detail["case"]
    exceptions = detail.get("exceptions", [])
    return CaseBanner(
        id=case["id"],
        query=case["query"],
        conflictDomain=case.get("conflict") or "Unspecified",
        status=_runtime(_map_status(case.get("status"))),
        stage=(case.get("current_stage") or "BOOTSTRAP"),
        counts=_map_case_counts(
            case.get("article_count", 0),
            case.get("event_count", 0),
            case.get("open_review_items", 0),
        ),
        reportPath=case.get("report_path"),
        automationMode=_map_automation(
            (case.get("metadata") or {}).get("bootstrap", {}).get("automation_mode")
            or case.get("routing_mode")
            or (case.get("metadata") or {}).get("routing_mode")
        ),
        hasNewMaterial=bool((case.get("metadata") or {}).get("last_retrieve_changed", False)),
        openExceptionsCount=_count_open_exceptions(exceptions),
        reviewNotes=case.get("review_notes"),
        lastUpdated=case.get("updated_at"),
    )


def _map_claim_evidence_link(item: dict[str, Any]) -> ClaimEvidenceLinkDTO:
    """Map one claim/evidence passage.

    ``relation`` stays the raw stored diagnostic value. ``effectiveRelation`` is
    the policy-resolved reading and defaults to ``uncertain`` -- never to support
    -- when a legacy payload carries no resolved value.
    """
    return ClaimEvidenceLinkDTO(
        id=item["id"],
        relation=item.get("relation", "supports"),
        confidenceScore=item.get("confidence_score"),
        sourceDiversityRank=item.get("source_diversity_rank"),
        title=item.get("title"),
        publisher=item.get("publisher"),
        originUrl=item.get("origin_url"),
        sourceType=item.get("source_type"),
        captureId=item.get("capture_id"),
        citationId=item.get("citation_id"),
        quote=item.get("quote"),
        startChar=item.get("start_char"),
        endChar=item.get("end_char"),
        alignmentStatus=item.get("alignment_status") or "not_provided",
        effectiveRelation=item.get("effective_relation") or "uncertain",
        assessmentOrigin=item.get("assessment_origin"),
        assessmentVersion=item.get("assessment_version"),
        diagnosticReason=item.get("diagnostic_reason"),
    )


def _compute_source_stance_breakdown(claim: dict[str, Any], all_sources: set[str]) -> SourceStanceBreakdown:
    evidence = claim.get("evidence", [])
    agreed = set()
    disagreed = set()
    for item in evidence:
        publisher = item.get("publisher")
        if not publisher:
            continue
        relation = item.get("relation", "supports")
        if relation == "opposes":
            disagreed.add(publisher)
        else:
            agreed.add(publisher)

    didnt_report = all_sources - agreed - disagreed
    return SourceStanceBreakdown(
        agreedSources=sorted(list(agreed)),
        disagreedSources=sorted(list(disagreed)),
        didntReportSources=sorted(list(didnt_report)),
    )


def _map_claim(claim: dict[str, Any], all_sources: set[str] | None = None) -> ClaimDTO:
    arbiter_reasoning = claim.get("arbiter_reasoning")
    mapped_reasoning = None
    if arbiter_reasoning and isinstance(arbiter_reasoning, dict):
        party_consensus = arbiter_reasoning.get("party_consensus", {})
        mapped_reasoning = ArbiterReasoningDTO(
            isFact=arbiter_reasoning.get("is_fact", ""),
            verificationRationale=arbiter_reasoning.get("verification_rationale", ""),
            partyConsensus=PartyConsensusDTO(
                unanimous=party_consensus.get("unanimous", False),
                supportingParties=party_consensus.get("supporting_parties", []),
                opposingParties=party_consensus.get("opposing_parties", []),
                neutralParties=party_consensus.get("neutral_parties", []),
            ),
        )

    party_positions_raw = claim.get("party_positions") or {}
    party_positions = {}
    for party_name, position in party_positions_raw.items():
        mapped_position = POSITION_MAP.get(position.upper() if isinstance(position, str) else position, "neutral")
        if mapped_position in ("for", "against", "neutral"):
            party_positions[party_name] = mapped_position

    stance_breakdown = _compute_source_stance_breakdown(claim, all_sources or set())

    return ClaimDTO(
        id=claim["id"],
        text=claim.get("claim_text", ""),
        verificationStatus=_runtime(
            _map_verification_status(claim.get("verification_status"))
        ),
        type=_runtime((claim.get("fact_allegation_type") or "ALLEGATION").lower()),
        controversyScore=claim.get("controversy_score"),
        supportCount=claim.get("support_count", 0),
        opposeCount=claim.get("oppose_count", 0),
        sourceDiversityCount=claim.get("source_diversity_count", 0),
        claimSignature=claim.get("claim_signature") or claim["id"],
        narrativeClusterId=claim.get("narrative_cluster_id"),
        verificationProvenance=claim.get("verification_provenance") or "unknown",
        arbiterReasoning=mapped_reasoning,
        partyPositions=party_positions,
        evidence=[
            _map_claim_evidence_link(item) for item in claim.get("evidence", [])
        ],
        sourceStanceBreakdown=stance_breakdown,
    )


def _collect_claim_ids_by_evidence(claims: list[dict[str, Any]]) -> dict[str, list[str]]:
    claim_ids_by_evidence: dict[str, list[str]] = {}
    for claim in claims:
        for evidence in claim.get("evidence", []):
            claim_ids_by_evidence.setdefault(evidence["id"], []).append(claim["id"])
    return claim_ids_by_evidence


def _map_evidence(evidence: dict[str, Any], claim_ids_by_evidence: dict[str, list[str]]) -> EvidenceDTO:
    return EvidenceDTO(
        id=evidence["id"],
        title=evidence.get("title"),
        originUrl=evidence.get("origin_url"),
        canonicalUrl=evidence.get("canonical_url"),
        publisher=evidence.get("publisher"),
        sourceType=evidence.get("source_type", "web"),
        verificationStatus=_runtime(
            _map_verification_status(evidence.get("verification_status"))
        ),
        rawVerificationStatus=_raw_verification_status(
            evidence.get("verification_status")
        ),
        publishedAt=evidence.get("published_at"),
        credibilityTier=evidence.get("credibility_tier") or "unknown",
        requiresHumanReview=bool(evidence.get("requires_human_review")),
        currentCaptureId=evidence.get("current_capture_id"),
        linkedClaims=claim_ids_by_evidence.get(evidence["id"], []),
        lineage=EvidenceLineageDTO(
            caseId=(evidence.get("lineage") or {}).get("case_id", ""),
            eventId=(evidence.get("lineage") or {}).get("event_id"),
            caseArticleId=(evidence.get("lineage") or {}).get("case_article_id"),
            origin=(evidence.get("lineage") or {}).get("origin", "native_ingestion"),
        )
        if evidence.get("lineage")
        else None,
        artifacts=[
            EvidenceArtifactDTO(
                id=item["id"],
                tool=item.get("tool", "unknown"),
                artifactType=item.get("artifact_type", "file"),
                sourcePath=item.get("source_path", ""),
                relation=item.get("relation", "derived_from"),
                importedAt=item.get("imported_at"),
            )
            for item in evidence.get("artifacts", [])
        ],
        verificationChecks=[
            EvidenceVerificationCheckDTO(
                id=item["id"],
                checkType=item.get("check_type", "unknown"),
                result=item.get("result", "unknown"),
                method=item.get("method"),
                notes=item.get("notes"),
                verifiedBy=item.get("verified_by"),
                verifiedAt=item.get("verified_at"),
            )
            for item in evidence.get("verification_checks", [])
        ],
    )


def _map_party(party: dict[str, Any], claims: list[dict[str, Any]], investigations: list[dict[str, Any]]) -> PartyDTO:
    party_name = party.get("canonical_name", "")
    positions = []
    associated_claims = 0
    for claim in claims:
        party_positions = claim.get("party_positions") or {}
        if party_name in party_positions:
            associated_claims += 1
            positions.append(party_positions[party_name])

    stance = "neutral"
    normalized = {POSITION_MAP.get(position, "neutral") for position in positions}
    if len(normalized) > 1:
        stance = "mixed"
    elif normalized:
        stance = normalized.pop()
    elif any(item.get("party_id") == party["id"] for item in investigations):
        stance = "mixed"

    party_investigation = next(
        (inv for inv in investigations if inv.get("party_id") == party["id"] or inv.get("party_name") == party_name),
        None
    )
    investigation_data = None
    claims_supported = 0
    claims_contested = 0
    if party_investigation:
        inv_data = party_investigation.get("investigation", {})
        investigation_data = party_investigation.get("investigation_data", inv_data)
        claims_supported = len(inv_data.get("claims_supported", []))
        claims_contested = len(inv_data.get("claims_contested", []))

    return PartyDTO(
        id=party["id"],
        name=party_name,
        aliases=party.get("aliases") or [],
        description=party.get("description") or "",
        overallStance=_runtime(stance),
        isModelInferred=not bool(party.get("is_bootstrap_confirmed")),
        associatedClaimsCount=associated_claims,
        investigationData=investigation_data,
        claimsSupported=claims_supported,
        claimsContested=claims_contested,
    )


def _map_timeline_event(event: dict[str, Any], claims: list[dict[str, Any]]) -> TimelineEventDTO:
    linked_evidence_ids = {
        item["id"]
        for claim in claims
        if claim.get("event_id") == event["id"]
        for item in claim.get("evidence", [])
    }
    return TimelineEventDTO(
        id=event["id"],
        timestamp=event.get("timestamp"),
        title=event.get("title", ""),
        summary=event.get("summary"),
        verificationStatus=_runtime(
            _map_verification_status(event.get("verification_status"))
        ),
        rawVerificationStatus=_raw_verification_status(
            event.get("verification_status")
        ),
        linkedEvidenceCount=len(linked_evidence_ids),
        locationCountryCode=event.get("location_country_code"),
        locationLat=event.get("location_lat"),
        locationLon=event.get("location_lon"),
        workflowRoute=event.get("workflow_route"),
        sourceUrl=event.get("source_url"),
    )


def _map_run_history(run: dict[str, Any]) -> RunHistoryItemDTO:
    return RunHistoryItemDTO(
        id=run["id"],
        stage=run.get("stage", "UNKNOWN"),
        model=run.get("model_used"),
        durationMs=run.get("duration_ms"),
        status=_runtime(RUN_STATUS_MAP.get(run.get("status", "").upper(), "pending")),
        fallbackCount=run.get("fallback_count", 0),
        parseFailureCount=run.get("parse_failure_count", 0),
        timestamp=run.get("started_at"),
        message=run.get("error_message"),
    )


def _map_narrative(narrative: dict[str, Any]) -> NarrativeDTO:
    return _map_narrative_with_claims(narrative, [])


def _map_narrative_with_claims(
    narrative: dict[str, Any], claims: list[dict[str, Any]]
) -> NarrativeDTO:
    cluster_id = narrative.get("cluster_id", "")
    claims_in_cluster = [
        claim for claim in claims if claim.get("narrative_cluster_id") == cluster_id
    ]
    source_keys = {
        item.get("origin_url") or item.get("publisher") or item.get("id")
        for claim in claims_in_cluster
        for item in claim.get("evidence", [])
        if item.get("origin_url") or item.get("publisher") or item.get("id")
    }
    source_count = len(source_keys)
    if source_count == 0 and claims_in_cluster:
        source_count = max(narrative.get("source_count", 0), 1)

    return NarrativeDTO(
        id=narrative["id"],
        clusterId=cluster_id,
        stanceSummary=narrative.get("stance_summary", ""),
        sourceCount=source_count,
        claimCount=len(claims_in_cluster),
        keyThemes=narrative.get("key_themes", []),
        mainEntities=narrative.get("main_entities", []),
    )


def _extract_all_sources(detail: dict[str, Any]) -> set[str]:
    sources: set[str] = set()
    for article in detail.get("articles", []):
        source = article.get("source")
        if source:
            sources.add(source)
    return sources


def _map_report(detail: dict[str, Any]) -> ReportDTO:
    """Current report plus its recorded provenance (A06/A07).

    The full case-detail payload carries no report body: ``markdownContent`` is
    only served by the dedicated report reader, which resolves proven bytes
    through the frozen artifact reader. A legacy path-only report leaves all
    provenance unknown, and this mapper never substitutes another run's bytes.
    """
    case = detail["case"]
    provenance = case.get("report_provenance") or {}
    analysis = provenance.get("analysis")
    return ReportDTO(
        status="generated" if case.get("report_path") else "pending",
        markdownPath=case.get("report_path"),
        markdownContent=None,
        manifestPath=case.get("latest_manifest_path"),
        generatingRunId=provenance.get("generatingRunId"),
        publishedAt=provenance.get("publishedAt"),
        analysis=(
            AnalysisObservationDTO(**analysis) if isinstance(analysis, dict) else None
        ),
    )


def map_current_report(payload: dict[str, Any]) -> ReportDTO:
    """The dedicated current-report reader payload to the frozen report DTO.

    ``markdownContent`` arrives already bounded and provenance-checked (or
    ``None``); this mapper performs no filesystem access and adds no field.
    """
    analysis = payload.get("analysis")
    return ReportDTO(
        status=payload["status"],
        markdownPath=payload.get("markdownPath"),
        markdownContent=payload.get("markdownContent"),
        manifestPath=payload.get("manifestPath"),
        generatingRunId=payload.get("generatingRunId"),
        publishedAt=payload.get("publishedAt"),
        analysis=(
            AnalysisObservationDTO(**analysis) if isinstance(analysis, dict) else None
        ),
    )


def map_pipeline_status(payload: dict[str, Any]) -> PipelineStatusDTO:
    """Map the bounded pipeline-status projection; no page/total mixing."""
    pointer = payload["pointer"]
    page = payload["page"]
    counts = payload["counts"]
    duration = payload["duration"]
    observed = payload["observed"]
    return PipelineStatusDTO(
        caseId=payload["caseId"],
        observedAt=payload["observedAt"],
        pointer=PipelinePointerDTO(**pointer),
        page=PipelinePageDTO(
            items=[_map_run_history(item) for item in page["items"]],
            total=page["total"],
            limit=page["limit"],
            offset=page["offset"],
            hasMore=page["hasMore"],
        ),
        counts=PipelineCountsDTO(**counts),
        stages=[
            StageAttemptSummaryDTO(
                stage=item["stage"],
                attemptsTotal=item["attemptsTotal"],
                latest=(
                    _map_run_history(item["latest"])
                    if item.get("latest")
                    else None
                ),
                latestDeterminable=item["latestDeterminable"],
                latestReason=item.get("latestReason"),
            )
            for item in payload["stages"]
        ],
        duration=PipelineDurationDTO(**duration),
        observed=PipelineObservedDTO(**observed),
    )


def map_case_detail(detail: dict[str, Any]) -> CaseDetailResponse:
    claims = detail.get("claims", [])
    claim_ids_by_evidence = _collect_claim_ids_by_evidence(claims)
    all_sources = _extract_all_sources(detail)
    workflow = detail.get("workflow") or {}
    taxonomy = workflow.get("taxonomy")

    return CaseDetailResponse(
        case=_map_case_banner(detail),
        tabs=CaseTabs(
            claims=[_map_claim(claim, all_sources) for claim in claims],
            evidence=[
                _map_evidence(item, claim_ids_by_evidence)
                for item in detail.get("evidence", [])
            ],
            exceptions=[_map_exception(item) for item in detail.get("exceptions", [])],
            parties=[
                _map_party(item, claims, detail.get("party_investigations", []))
                for item in detail.get("parties", [])
            ],
            timeline=[
                _map_timeline_event(item, claims)
                for item in detail.get("events", [])
            ],
            runHistory=[
                _map_run_history(item)
                for item in detail.get("stage_runs", [])
            ],
            narratives=[
                _map_narrative_with_claims(item, claims)
                for item in detail.get("narratives", [])
            ],
            osintArtifacts=[
                OsintArtifactDTO(
                    id=item["id"],
                    tool=item.get("tool", "unknown"),
                    artifactType=item.get("artifact_type", "file"),
                    sourcePath=item.get("source_path", ""),
                    importedAt=item.get("imported_at"),
                    importMetadata=item.get("import_metadata", {}),
                )
                for item in detail.get("osint_artifacts", [])
            ],
            workflow=WorkflowDiagnosticsDTO(
                taxonomy=TaxonomyDTO(
                    id=taxonomy["id"],
                    kind=taxonomy.get("kind", "bias_review"),
                    version=taxonomy.get("version", "unknown"),
                    path=taxonomy.get("path"),
                    checksum=taxonomy.get("checksum", ""),
                )
                if taxonomy
                else None,
                checkpoints=[
                    WorkflowCheckpointDTO(
                        id=item["id"],
                        stageName=item.get("stage_name", ""),
                        checkpointKey=item.get("checkpoint_key", ""),
                        status=item.get("status", "unknown"),
                        summary=item.get("summary"),
                        retryCount=item.get("retry_count", 0),
                        payload=item.get("payload", {}),
                        createdAt=item.get("created_at"),
                    )
                    for item in workflow.get("checkpoints", [])
                ],
                agentOutputs=[
                    AgentOutputDTO(
                        id=item["id"],
                        stageName=item.get("stage_name", ""),
                        agentName=item.get("agent_name", ""),
                        outputType=item.get("output_type", "stage_result"),
                        summary=item.get("summary"),
                        payload=item.get("payload", {}),
                        taxonomyVersionId=item.get("taxonomy_version_id"),
                        createdAt=item.get("created_at"),
                    )
                    for item in workflow.get("agent_outputs", [])
                ],
            ),
            report=_map_report(detail),
        ),
    )


def _map_capture_summary(item: dict[str, Any]) -> CaptureSummaryDTO:
    return CaptureSummaryDTO(
        id=item["id"],
        evidenceId=item.get("evidence_id"),
        textSha256=item.get("text_sha256"),
        normalizedTextSha256=item.get("normalized_text_sha256"),
        normalizationVersion=item.get("normalization_version"),
        captureKind=item.get("capture_kind"),
        recordedAt=item.get("recorded_at"),
        observedAt=item.get("observed_at"),
        metadata=item.get("metadata") or {},
        charLength=item.get("char_length", 0),
        isCurrent=bool(item.get("is_current")),
    )


def _evidence_source_kwargs(item: dict[str, Any]) -> dict[str, Any]:
    """Keyword arguments shared by the citation and evidence detail DTOs."""
    return {
        "id": item["id"],
        "eventId": item.get("event_id"),
        "caseArticleId": item.get("case_article_id"),
        "evidenceType": item.get("evidence_type"),
        "sourceType": item.get("source_type"),
        "title": item.get("title"),
        "publisher": item.get("publisher"),
        "originUrl": item.get("origin_url"),
        "canonicalUrl": item.get("canonical_url"),
        "publishedAt": item.get("published_at"),
        "verificationStatus": _map_verification_status(
            item.get("verification_status")
        ),
        "credibilityTier": item.get("credibility_tier"),
        "requiresHumanReview": bool(item.get("requires_human_review")),
        "captureMetadata": item.get("capture_metadata") or {},
    }


def map_citation_detail(payload: dict[str, Any]) -> CitationDTO:
    """Map a frozen citation read model (resolvable without a live claim)."""
    evidence = payload.get("evidence")
    capture = payload.get("capture")
    return CitationDTO(
        id=payload["id"],
        caseId=payload["case_id"],
        captureId=payload.get("capture_id"),
        evidenceId=payload.get("evidence_id"),
        originalClaimId=payload.get("original_claim_id"),
        claimSignature=payload.get("claim_signature"),
        claimText=payload.get("claim_text", ""),
        relationship=payload.get("relationship") or "uncertain",
        quote=payload.get("quote", ""),
        startChar=payload.get("start_char"),
        endChar=payload.get("end_char"),
        alignmentStatus=payload.get("alignment_status") or "not_provided",
        alignmentVersion=payload.get("alignment_version"),
        assessmentOrigin=payload.get("assessment_origin"),
        assessmentVersion=payload.get("assessment_version"),
        assessmentMetadata=payload.get("assessment_metadata") or {},
        recordedAt=payload.get("recorded_at"),
        liveClaimPresent=bool(payload.get("live_claim_present")),
        liveClaimId=payload.get("live_claim_id"),
        evidence=(
            EvidenceSourceDTO(**_evidence_source_kwargs(evidence))
            if isinstance(evidence, dict)
            else None
        ),
        capture=(
            _map_capture_summary(capture) if isinstance(capture, dict) else None
        ),
    )


def _map_snapshot_live_state(
    item: dict[str, Any] | None,
) -> SnapshotLiveStateDTO | None:
    """Map the frozen-vs-current comparison of a snapshot entity."""
    if not item:
        return None
    return SnapshotLiveStateDTO(
        present=bool(item.get("present")),
        claimSignature=item.get("claim_signature"),
        textMatchesSnapshot=item.get("text_matches_snapshot"),
        currentCaptureId=item.get("current_capture_id"),
        currentCaptureMatchesSnapshot=item.get("current_capture_matches_snapshot"),
    )


def map_claim_detail(payload: dict[str, Any]) -> ClaimDetailDTO:
    """Map one claim read model, including its evidence passages."""
    counts = payload.get("counts") or {}
    return ClaimDetailDTO(
        id=payload["id"],
        caseId=payload["case_id"],
        eventId=payload.get("event_id"),
        claimText=payload.get("claim_text", ""),
        claimSignature=payload.get("claim_signature") or payload["id"],
        verificationStatus=_runtime(
            _map_verification_status(payload.get("verification_status"))
        ),
        verificationProvenance=payload.get("verification_provenance") or "unknown",
        type=_runtime(
            (payload.get("fact_allegation_type") or "ALLEGATION").lower()
        ),
        controversyScore=payload.get("controversy_score"),
        narrativeClusterId=payload.get("narrative_cluster_id"),
        partyPositions=payload.get("party_positions") or {},
        counts=ClaimCountsDTO(
            supportCount=counts.get("support_count", 0),
            opposeCount=counts.get("oppose_count", 0),
            sourceDiversityCount=counts.get("source_diversity_count", 0),
            evidenceCount=counts.get("evidence_count", 0),
        ),
        passages=[
            _map_claim_evidence_link(item) for item in payload.get("passages", [])
        ],
        snapshotId=payload.get("snapshot_id"),
        liveState=_map_snapshot_live_state(payload.get("live_state")),
    )


def map_evidence_detail(payload: dict[str, Any]) -> EvidenceDetailDTO:
    """Map one evidence read model: metadata, capture list, claim references."""
    return EvidenceDetailDTO(
        **_evidence_source_kwargs(payload),
        currentCaptureId=payload.get("current_capture_id"),
        captures=[
            _map_capture_summary(item) for item in payload.get("captures", [])
        ],
        relatedClaims=[
            EvidenceClaimReferenceDTO(
                claimId=item["claim_id"],
                claimText=item.get("claim_text", ""),
                claimSignature=item.get("claim_signature"),
                linkId=item.get("link_id"),
                effectiveRelation=item.get("effective_relation") or "uncertain",
                relation=item.get("relation"),
                alignmentStatus=item.get("alignment_status") or "not_provided",
                citationId=item.get("citation_id"),
                captureId=item.get("capture_id"),
                quote=item.get("quote"),
                startChar=item.get("start_char"),
                endChar=item.get("end_char"),
                diagnosticReason=item.get("diagnostic_reason"),
            )
            for item in payload.get("related_claims", [])
        ],
        snapshotId=payload.get("snapshot_id"),
        unavailableCaptureIds=payload.get("unavailable_capture_ids") or [],
        liveState=_map_snapshot_live_state(payload.get("live_state")),
    )


def map_capture_window(payload: dict[str, Any]) -> CaptureWindowDTO:
    """Map one bounded capture text window."""
    return CaptureWindowDTO(
        captureId=payload["capture_id"],
        evidenceId=payload["evidence_id"],
        start=payload["start"],
        length=payload["length"],
        totalLength=payload["total_length"],
        text=payload.get("text", ""),
        textSha256=payload.get("text_sha256"),
        captureKind=payload.get("capture_kind"),
        recordedAt=payload.get("recorded_at"),
        observedAt=payload.get("observed_at"),
        metadata=payload.get("metadata") or {},
    )


def map_claims_overview(detail: dict[str, Any]) -> ClaimsOverviewResponse:
    claims = detail.get("claims", [])
    all_sources = _extract_all_sources(detail)
    return ClaimsOverviewResponse(
        claims=[_map_claim(claim, all_sources) for claim in claims],
        narratives=[
            _map_narrative_with_claims(item, claims)
            for item in detail.get("narratives", [])
        ],
    )

def _map_source_member(item: dict[str, Any]) -> SourceMemberDTO:
    return SourceMemberDTO(
        evidenceId=item["evidence_id"],
        publisher=item.get("publisher"),
        publisherKey=item.get("publisher_key"),
        publisherKeyProvisional=bool(item.get("publisher_key_provisional")),
        host=item.get("host"),
        originUrl=item.get("origin_url"),
        canonicalUrl=item.get("canonical_url"),
        sourceUrl=item.get("source_url"),
        caseArticleId=item.get("case_article_id"),
        explicitOriginKey=item.get("explicit_origin_key"),
        captureId=item.get("capture_id"),
        captureKind=item.get("capture_kind"),
        captureTextSha256=item.get("capture_text_sha256"),
        captureNormalizedTextSha256=item.get("capture_normalized_text_sha256"),
        captureCharLength=item.get("capture_char_length"),
        recordedAt=item.get("recorded_at"),
        observedAt=item.get("observed_at"),
        copyFingerprint=item.get("copy_fingerprint"),
        copyNonWhitespaceCount=item.get("copy_non_whitespace_count", 0),
        dependencyReasons=item.get("dependency_reasons") or [],
    )


def map_source_summary(payload: dict[str, Any]) -> SourceSummaryDTO:
    """Map one source dependency summary (case- or claim-scoped)."""
    policy = payload.get("policy") or {}
    return SourceSummaryDTO(
        caseId=payload["case_id"],
        scope=payload.get("scope") or "case",
        claimId=payload.get("claim_id"),
        claimSignature=payload.get("claim_signature"),
        evidenceCount=payload.get("evidence_count", 0),
        distinctPublisherCount=payload.get("distinct_publisher_count", 0),
        dependencyGroupCount=payload.get("dependency_group_count", 0),
        unknownPublisherCount=payload.get("unknown_publisher_count", 0),
        independenceStatus=payload.get("independence_status") or "unknown",
        policy=SourcePolicyDTO(
            version=policy.get("version", "source-dependency-policy-v1"),
            urlNormalization=policy.get("url_normalization") or [],
            publisherIdentity=policy.get("publisher_identity") or [],
            dependencyEdges=policy.get("dependency_edges") or [],
            textFingerprint=policy.get("text_fingerprint", "text-fingerprint-v1"),
            textFingerprintNormalization=policy.get(
                "text_fingerprint_normalization", ""
            ),
            minCopyNonWhitespaceCodePoints=policy.get(
                "min_copy_non_whitespace_code_points", 200
            ),
            limitations=policy.get("limitations") or [],
        ),
        publisherCounts=[
            PublisherCountDTO(
                publisherKey=item["publisher_key"],
                publisher=item.get("publisher"),
                evidenceCount=item.get("evidence_count", 0),
                dependencyGroupCount=item.get("dependency_group_count", 0),
                provisional=bool(item.get("provisional")),
            )
            for item in payload.get("publisher_counts", [])
        ],
        groups=[
            SourceDependencyGroupDTO(
                id=group["id"],
                reasons=group.get("reasons") or [],
                publisherKeys=group.get("publisher_keys") or [],
                evidenceCount=group.get("evidence_count", 0),
                members=[
                    _map_source_member(member)
                    for member in group.get("members", [])
                ],
            )
            for group in payload.get("groups", [])
        ],
    )

def _map_comparison_analysis_scope(
    item: dict[str, Any] | None,
) -> ComparisonAnalysisScopeDTO | None:
    if not isinstance(item, dict):
        return None
    return ComparisonAnalysisScopeDTO(
        status=item.get("status"),
        startChar=item.get("start_char"),
        endChar=item.get("end_char"),
        bodyCharCount=item.get("body_char_count"),
        inputLimit=item.get("input_limit"),
        sourceAvailable=item.get("source_available"),
        reason=item.get("reason"),
    )


def _map_comparison_coverage(item: dict[str, Any]) -> ComparisonCoverageDTO:
    return ComparisonCoverageDTO(
        linkedClaimCount=item.get("linked_claim_count", 0),
        attributedClaimCount=item.get("attributed_claim_count", 0),
        attributedLinkCount=item.get("attributed_link_count", 0),
        otherCaptureLinkCount=item.get("other_capture_link_count", 0),
        unattributedLinkCount=item.get("unattributed_link_count", 0),
        claimLinkageStatus=item.get("claim_linkage_status", "empty"),
        historicalAnalysisAvailable=bool(item.get("historical_analysis_available")),
        caveat=item.get("caveat"),
    )


def _map_comparison_side(item: dict[str, Any]) -> ComparisonSideDTO:
    return ComparisonSideDTO(
        evidenceId=item["evidence_id"],
        captureId=item["capture_id"],
        title=item.get("title"),
        publisher=item.get("publisher"),
        originUrl=item.get("origin_url"),
        canonicalUrl=item.get("canonical_url"),
        publishedAt=item.get("published_at"),
        sourceType=item.get("source_type"),
        verificationStatus=item.get("verification_status"),
        captureKind=item.get("capture_kind"),
        recordedAt=item.get("recorded_at"),
        observedAt=item.get("observed_at"),
        textSha256=item.get("text_sha256"),
        charLength=item.get("char_length", 0),
        analysisScope=_map_comparison_analysis_scope(item.get("analysis_scope")),
        publisherKey=item.get("publisher_key"),
        publisherKeyProvisional=bool(item.get("publisher_key_provisional")),
        host=item.get("host"),
        sourceUrl=item.get("source_url"),
        copyFingerprint=item.get("copy_fingerprint"),
        copyNonWhitespaceCount=item.get("copy_non_whitespace_count", 0),
        coverage=_map_comparison_coverage(item.get("coverage") or {}),
    )


def _map_comparison_passage(item: dict[str, Any]) -> ComparisonPassageDTO:
    return ComparisonPassageDTO(
        claimId=item.get("claim_id"),
        claimText=item.get("claim_text", ""),
        claimSignature=item.get("claim_signature"),
        linkId=item.get("link_id"),
        citationId=item.get("citation_id"),
        captureId=item.get("capture_id"),
        relationship=item.get("relationship") or "uncertain",
        rawRelation=item.get("raw_relation"),
        alignmentStatus=item.get("alignment_status") or "not_provided",
        quote=item.get("quote"),
        startChar=item.get("start_char"),
        endChar=item.get("end_char"),
        assessmentOrigin=item.get("assessment_origin"),
        assessmentVersion=item.get("assessment_version"),
        diagnosticReason=item.get("diagnostic_reason"),
    )


def _map_comparison_claim_side(
    item: dict[str, Any] | None,
) -> ComparisonClaimSideDTO | None:
    if not isinstance(item, dict):
        return None
    return ComparisonClaimSideDTO(
        claimIds=item.get("claim_ids") or [],
        claimId=item.get("claim_id"),
        claimText=item.get("claim_text", ""),
        claimSignature=item.get("claim_signature"),
        passages=[
            _map_comparison_passage(passage)
            for passage in item.get("passages", [])
        ],
    )


def _map_comparison_contradiction(
    item: dict[str, Any],
) -> ComparisonContradictionDTO:
    return ComparisonContradictionDTO(
        explicit=bool(item.get("explicit")),
        conflict=bool(item.get("conflict")),
        leftRelationships=item.get("left_relationships") or [],
        rightRelationships=item.get("right_relationships") or [],
        reason=item.get("reason") or "No explicitly assessed contradiction.",
    )


def _map_comparison_row(item: dict[str, Any]) -> ComparisonRowDTO:
    return ComparisonRowDTO(
        claimSignature=item["claim_signature"],
        claimText=item.get("claim_text", ""),
        status=item.get("status") or "shared",
        left=_map_comparison_claim_side(item.get("left")),
        right=_map_comparison_claim_side(item.get("right")),
        contradiction=_map_comparison_contradiction(
            item.get("contradiction") or {}
        ),
        caveat=item.get("caveat"),
    )


def _map_comparison_dependency(item: dict[str, Any]) -> ComparisonDependencyDTO:
    return ComparisonDependencyDTO(
        detected=bool(item.get("detected")),
        copyDetected=bool(item.get("copy_detected")),
        reasons=item.get("reasons") or [],
        leftPublisherKey=item.get("left_publisher_key"),
        rightPublisherKey=item.get("right_publisher_key"),
        message=item.get("message") or "",
    )


def map_comparison(payload: dict[str, Any]) -> ComparisonDTO:
    """Map one deterministic two-capture comparison read model."""
    claims = payload.get("claims") or {}
    policy = payload.get("policy") or {}
    return ComparisonDTO(
        caseId=payload["case_id"],
        left=_map_comparison_side(payload["left"]),
        right=_map_comparison_side(payload["right"]),
        leftCaptureId=payload["left_capture_id"],
        rightCaptureId=payload["right_capture_id"],
        dependency=_map_comparison_dependency(payload.get("dependency") or {}),
        claims=ComparisonClaimsPageDTO(
            rows=[
                _map_comparison_row(row) for row in claims.get("rows", [])
            ],
            total=claims.get("total", 0),
            limit=claims.get("limit", 25),
            offset=claims.get("offset", 0),
            hasMore=bool(claims.get("has_more")),
        ),
        policy=ComparisonPolicyDTO(
            version=policy.get("version", "comparison-read-policy-v1"),
            claimIdentity=policy.get("claim_identity", ""),
            alignment=policy.get("alignment", ""),
            dependencyPolicy=policy.get(
                "dependency_policy", "source-dependency-policy-v1"
            ),
            limitations=policy.get("limitations") or [],
        ),
        caveats=payload.get("caveats") or [],
        snapshotId=payload.get("snapshot_id"),
    )


def map_investigation_run(payload: dict[str, Any]) -> InvestigationRunDTO:
    """Map one grouped-run summary (newest-first list or run detail base)."""
    return InvestigationRunDTO(
        id=payload["id"],
        caseId=payload["caseId"],
        sequence=payload["sequence"],
        trigger=payload["trigger"],
        requestedStartStage=payload.get("requestedStartStage"),
        status=payload["status"],
        coverage=payload["coverage"],
        startedAt=payload.get("startedAt"),
        completedAt=payload.get("completedAt"),
        predecessorRunId=payload.get("predecessorRunId"),
        baselineSnapshotId=payload.get("baselineSnapshotId"),
        resultSnapshotId=payload.get("resultSnapshotId"),
        snapshotId=payload.get("snapshotId"),
        errorMessage=payload.get("errorMessage"),
    )


def map_investigation_run_detail(
    payload: dict[str, Any],
) -> InvestigationRunDetailDTO:
    base = map_investigation_run(payload)
    return InvestigationRunDetailDTO(
        **base.model_dump(),
        parameterSnapshot=payload.get("parameterSnapshot") or {},
        coverageDetails=payload.get("coverageDetails") or {},
        error=payload.get("error"),
    )


def map_investigation_run_list(
    payload: dict[str, Any],
) -> InvestigationRunListDTO:
    return InvestigationRunListDTO(
        items=[map_investigation_run(item) for item in payload.get("items", [])],
        total=payload["total"],
        limit=payload["limit"],
        offset=payload["offset"],
        hasMore=bool(payload.get("hasMore")),
    )


def map_artifact_descriptor(payload: dict[str, Any]) -> ArtifactDescriptorDTO:
    """Map one published-artifact descriptor; no path field exists to leak."""
    return ArtifactDescriptorDTO(
        artifactId=payload["artifactId"],
        type=payload["type"],
        displayName=payload["displayName"],
        downloadUrl=payload["downloadUrl"],
        recordedChecksum=payload.get("recordedChecksum"),
        checksumKind=payload["checksumKind"],
        publishedAt=payload.get("publishedAt"),
    )


def map_run_changes(payload: dict[str, Any]) -> RunChangesDTO:
    return RunChangesDTO(
        availability=payload["availability"],
        baselineSnapshotId=payload.get("baselineSnapshotId"),
        targetSnapshotId=payload.get("targetSnapshotId"),
        coverage=payload["coverage"],
        coverageNote=payload.get("coverageNote"),
        items=[ChangeItemDTO(**item) for item in payload.get("items", [])],
        total=payload["total"],
        limit=payload["limit"],
        offset=payload["offset"],
        hasMore=bool(payload.get("hasMore")),
    )


def map_snapshot_summary(payload: dict[str, Any]) -> SnapshotSummaryDTO:
    return SnapshotSummaryDTO(
        id=payload["id"],
        caseId=payload["caseId"],
        investigationRunId=payload["investigationRunId"],
        baselineSnapshotId=payload.get("baselineSnapshotId"),
        schemaVersion=payload["schemaVersion"],
        identityVersion=payload["identityVersion"],
        policyVersion=payload["policyVersion"],
        semanticHash=payload["semanticHash"],
        createdAt=payload.get("createdAt"),
        counts=payload.get("counts") or {},
        observedAt=payload.get("observedAt"),
    )


def _map_snapshot_comparison_side(payload: dict[str, Any]) -> SnapshotComparisonSideDTO:
    return SnapshotComparisonSideDTO(
        sequence=payload["sequence"],
        createdAt=payload.get("createdAt"),
        schemaVersion=payload["schemaVersion"],
        identityVersion=payload["identityVersion"],
        policyVersion=payload["policyVersion"],
    )


def _map_snapshot_comparison_ref(payload: dict[str, Any]) -> SnapshotComparisonRefDTO:
    return SnapshotComparisonRefDTO(
        snapshotId=payload["snapshotId"],
        claimId=payload.get("claimId"),
        evidenceId=payload.get("evidenceId"),
        captureId=payload.get("captureId"),
        citationId=payload.get("citationId"),
    )


def _map_snapshot_comparison_item(
    payload: dict[str, Any],
) -> SnapshotComparisonItemDTO:
    refs = payload.get("refs") or {}
    return SnapshotComparisonItemDTO(
        entityType=payload["entityType"],
        entityId=payload["entityId"],
        changeKind=payload["changeKind"],
        changedFields=list(payload.get("changedFields") or []),
        before=payload.get("before"),
        after=payload.get("after"),
        refs=SnapshotComparisonItemRefsDTO(
            baseline=_map_snapshot_comparison_ref(refs["baseline"]),
            target=_map_snapshot_comparison_ref(refs["target"]),
        ),
    )


def map_snapshot_comparison(payload: dict[str, Any]) -> SnapshotComparisonDTO:
    """Map the ad-hoc snapshot comparison reader onto the pinned DTO.

    A ready response always carries an integer ``total`` and
    ``unavailableReason: null``; an unavailable one carries no items,
    ``total: null`` and ``hasMore: false``.
    """
    return SnapshotComparisonDTO(
        mode=payload["mode"],
        comparisonPolicyVersion=payload["comparisonPolicyVersion"],
        baselineSnapshotId=payload["baselineSnapshotId"],
        targetSnapshotId=payload["targetSnapshotId"],
        baselineRunId=payload["baselineRunId"],
        targetRunId=payload["targetRunId"],
        baselineCoverage=payload["baselineCoverage"],
        targetCoverage=payload["targetCoverage"],
        baselineMetadata=_map_snapshot_comparison_side(payload["baselineMetadata"]),
        targetMetadata=_map_snapshot_comparison_side(payload["targetMetadata"]),
        availability=payload["availability"],
        unavailableReason=payload.get("unavailableReason"),
        items=[
            _map_snapshot_comparison_item(item)
            for item in payload.get("items") or []
        ],
        total=payload.get("total"),
        limit=payload["limit"],
        offset=payload["offset"],
        hasMore=bool(payload.get("hasMore")),
    )


def map_search(payload: dict[str, Any]) -> SearchResponseDTO:
    """Map a case search read model onto the pinned S02 response contract.

    Snippets are passed through as plain text; no markup is generated or
    injected here.
    """
    filters = payload.get("applied_filters") or {}
    return SearchResponseDTO(
        caseId=payload["case_id"],
        query=payload["query"],
        total=payload["total"],
        limit=payload["limit"],
        offset=payload["offset"],
        appliedFilters=SearchAppliedFiltersDTO(
            type=_runtime(filters.get("type")),
            publisher=filters.get("publisher"),
            status=_runtime(filters.get("status")),
            publishedFrom=filters.get("published_from"),
            publishedTo=filters.get("published_to"),
        ),
        items=[
            SearchResultItemDTO(
                resultType=_runtime(item["result_type"]),
                id=item["id"],
                claimId=item.get("claim_id"),
                evidenceId=item.get("evidence_id"),
                eventId=item.get("event_id"),
                captureId=item.get("capture_id"),
                title=item.get("title"),
                snippet=item.get("snippet") or "",
                matchedField=_runtime(item["matched_field"]),
                publisher=item.get("publisher"),
                status=_runtime(item.get("status")),
                publishedAt=item.get("published_at"),
            )
            for item in payload.get("items", [])
        ],
    )
