import { describe, expect, it } from 'vitest';

import { investigationRunsKey, pipelineStatusKey } from './query-keys';

/**
 * A07/A04: a cache key carries every input that changes the response. Two
 * pages or two limits are distinct entries; no consumer may share one
 * ambiguous `['investigation-runs', caseId]` cache entry while asking for a
 * different slice.
 */
describe('recorded-read query keys', () => {
  it('includes explicit limit and offset dimensions', () => {
    expect(investigationRunsKey('case-1', { limit: 25, offset: 50 })).toEqual([
      'investigation-runs',
      'case-1',
      { limit: 25, offset: 50 },
    ]);
    expect(pipelineStatusKey('case-1', { limit: 25, offset: 25 })).toEqual([
      'pipeline-status',
      'case-1',
      { limit: 25, offset: 25 },
    ]);
  });

  it('keeps the 25/page history and the 50/0 selector as distinct entries', () => {
    expect(investigationRunsKey('case-1', { limit: 25, offset: 0 })).not.toEqual(
      investigationRunsKey('case-1', { limit: 50, offset: 0 })
    );
    expect(investigationRunsKey('case-1', { limit: 25, offset: 25 })).not.toEqual(
      investigationRunsKey('case-1', { limit: 25, offset: 0 })
    );
  });

  it('scopes every key to its case', () => {
    expect(investigationRunsKey('case-1')).not.toEqual(investigationRunsKey('case-2'));
    expect(pipelineStatusKey('case-1')).not.toEqual(pipelineStatusKey('case-2'));
  });

  it('defaults to the documented first page', () => {
    expect(investigationRunsKey('case-1')).toEqual([
      'investigation-runs',
      'case-1',
      { limit: 25, offset: 0 },
    ]);
  });
});
