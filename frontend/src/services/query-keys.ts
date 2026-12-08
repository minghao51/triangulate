/**
 * Reusable React Query keys for recorded reads.
 *
 * A key carries every input that changes the response, so two pages or two
 * limits never share one cache entry. Grouped-run consumers pass an explicit
 * `{limit, offset}`: the run-history page (25/page) and the run selector
 * (50/0) are deliberately distinct entries, not one ambiguous key. The
 * pipeline-status key carries its own page dimensions the same way.
 */

import type { RunQuery } from './api';

const dimensions = (query: RunQuery) => ({
  limit: query.limit ?? 25,
  offset: query.offset ?? 0,
});

export const investigationRunsKey = (caseId: string, query: RunQuery = {}) =>
  ['investigation-runs', caseId, dimensions(query)] as const;

export const pipelineStatusKey = (caseId: string, query: RunQuery = {}) =>
  ['pipeline-status', caseId, dimensions(query)] as const;
