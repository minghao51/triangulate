import { describe, expect, it } from 'vitest';

import { parseNodeId } from './node-id';

describe('parseNodeId click contract', () => {
  const uuid = '3f2c9a7e-1b4d-4c8a-9e6f-0a1b2c3d4e5f';

  it.each([
    ['keeps the complete entity id when it contains hyphens', 'claim-abc-def-123', 'abc-def-123', 'claim'],
    ['keeps a UUID entity id intact for evidence', `evidence-${uuid}`, uuid, 'evidence'],
    ['keeps a UUID entity id intact for party', `party-${uuid}`, uuid, 'party'],
    ['keeps unicode entity ids intact', 'party-组织-α', '组织-α', 'party'],
    ['still parses non-hyphenated claim ids', 'claim-1', '1', 'claim'],
    ['still parses non-hyphenated evidence ids', 'evidence-e2', 'e2', 'evidence'],
    ['still parses non-hyphenated party ids', 'party-p3', 'p3', 'party'],
  ])('%s', (_name, input, nodeId, nodeType) => {
    expect(parseNodeId(input)).toEqual({ nodeId, nodeType });
  });

  it('rejects an unknown type prefix or a missing entity id', () => {
    expect(parseNodeId('article-abc-def')).toBeNull();
    expect(parseNodeId('claim-')).toBeNull();
    expect(parseNodeId('-abc-def')).toBeNull();
    expect(parseNodeId('no-delimiter')).toBeNull();
  });
});
