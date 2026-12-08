# A04 — Mobile Pipeline Monitor and reader quality

**Proposed · P2 · S for mobile slice, M for all · Waves 1/3.** [Bundle specification](../20261204-application-audit-remediation-specification.md). Start with mobile stage overlap; coordinate history data fetching with A07.

## Evidence and edit surface

At 375px all adjacent stage controls overlapped by 20px even though document width stayed 375px. Keyboard activation worked. Run History paints every non-success as error, drops known zero duration and shows at most 50 grouped rows with no paging. Read [stage styles](../../../frontend/src/components/data-visualization/PipelineFlow.css), [pipeline view](../../../frontend/src/pages/PipelineMonitor.tsx), [history reader](../../../frontend/src/pages/tabs/RunHistoryTab.tsx), and [launch guide](../../../frontend/src/pages/OperatorLaunchGuide.tsx). The report identity label belongs to A06.

## Implementation contract

- **Mobile first:** present stages as a vertical list on narrow layouts; keep stage order, readable labels, comfortably separated targets, visible focus, selected detail and existing attempt semantics. Wide layout can keep a horizontal track where all targets fit. Collapse repeated caveat text without blurring recorded versus configured order. Keep the existing keyboard operability.
- **History:** render success/error/running/pending/skipped and unknown distinctly; show messages as details, not as the status. Render zero duration, missing, and invalid values differently. Keep machine-readable exact times with `<time datetime>`, readable local time and access to exact UTC; invalid legacy dates must not crash the screen. Show grouped-list loading distinct from empty. Give narrow users a named scroll region with a visible cue or a stacked list. Connect stage attempt to group/report only when the API has the explicit association; never infer it from array order or timestamps.
- **Pagination:** browse the older grouped runs using the existing limit/offset API; deterministic sequence ordering and independent query keys that include page inputs. Keep selection scoped to the case and reset/clamp on case or data change. Coordinate any stage-attempt pagination or linkage DTO addition with A07.
- **Launch guide:** copy the exact documented CLI command on an explicit keyboard-accessible action, give feedback and allow manual selection if clipboard is unavailable. Make the next action clear: create/run in CLI, then open Case Explorer. No new browser actions that trigger pipelines.

## Regression and acceptance

Test layout at 320/375/768/1280px with realistic long labels and zoom; assert adjacent target rectangles do not intersect, stage controls are not clipped, and focus/Enter reveal the right stage. Test every API status, zero/unknown duration, invalid timestamp, grouped loading, more than 50 runs, and clipboard denied. Re-run focused Vitest, keyboard/browser gate and frontend check. Capture before/after mobile evidence; a document-overflow assertion alone is not acceptance.
