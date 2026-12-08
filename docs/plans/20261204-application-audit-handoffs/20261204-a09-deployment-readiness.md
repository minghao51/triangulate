# A09 — Shared deployment readiness (owner decision)

**Proposed · Conditional deployment blocker · L · separate from Waves 1–3.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Current default is loopback on a trusted machine. That is not an authentication or authorization control for shared deployment.

## Decision before implementation

Read [HTTP boundary](../../reference/http-api.md), [CLI bind options](../../../src/cli/main.py), [runtime configuration](../../../src/runtime.py), and [D01/deployment backlog](../20261121-remaining-work-after-release-c.md). If the owner chooses **local-only**, document that decision and keep trusted/loopback defaults; no identity or hosting work is required. If the owner requests a shared service, collect the intended audience, case sensitivity and access model, identity provider, hosting topology, operating owner, audit retention, restore targets, and rollback authority. Deliver a separate design for approval before opening a network listener.

## Required design and rehearsal for shared service

- Define authenticated access and per-case authorization for reads, downloads and the three review writes. Bind recorded actor identity to the authenticated user, not a submitted display name. Cover least privilege, separation of review rights, session/request protections, TLS and network exposure. Maintain the prohibition on web-triggered pipelines unless explicitly re-scoped.
- Distinguish `/health` process liveness from readiness. Readiness should be bounded, sanitized, non-mutating and scoped to the approved database/schema/artifact capabilities; report FTS5/search capability honestly if required for rollout. Verify explicit compatible startup assumptions and output-root agreement.
- Rehearse an internally consistent backup/restore of SQLite and report/capture artifacts on a disposable copy. Record snapshot approach, checksums, integrity and reader checks, RPO/RTO targets chosen by the owner, and rollback criteria. Confirm no restored workspace depends on the original checkout's paths. D01 is a distinct historical reconciliation effort, not a prerequisite to remediate code and never authorized here.
- Require A07 current/frozen artifact parity, A08 candidate evidence, and synthetic role/authorization tests with denial cases and audit attribution before any rollout. Add operator documentation for secret ownership, readiness failures, restore, rollback and incident escalation. No production migration, credential setup, DNS changes, or rollout from this planning card.

## Acceptance

Return the owner decision and an approved-scope readiness packet: architecture/access matrix, risk and data handling notes, exact synthetic verification, restore rehearsal evidence, and rollout/rollback checklist. An unauthenticated service must not be offered to an untrusted audience. No deployment is implied by code acceptance.
