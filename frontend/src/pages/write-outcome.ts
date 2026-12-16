import { ApiError } from '../services/api-error';

/**
 * Shared write-outcome model for operator writes (review/annotation forms and
 * exception-row actions).
 *
 * Each write owns one of these states. They are distinguished by their own words
 * (not colour) so an operator can tell a writer conflict from a rejected target,
 * a lost response from a saved write, and a stale form from a fresh one. The
 * mutations set `retry: false`: nothing repeats a POST by itself. Only the
 * operator can, and only after confirming.
 */
export type WriteStateKind =
  | 'idle'
  | 'pending'
  | 'saved'
  | 'conflict'
  | 'blocked'
  | 'failed'
  | 'uncertain'
  | 'reconciled'
  | 'refresh-failed'
  | 'stale';

export interface WriteState {
  kind: WriteStateKind;
  detail?: string | null;
  /** `dataUpdatedAt` of the read refresh that proved this save. */
  epoch?: number;
}

/** A state a failed (or acknowledged) write can actually land in; never `idle`. */
export type ActiveWriteState = WriteState & { kind: Exclude<WriteStateKind, 'idle'> };

export type WriteTone = 'success' | 'warning' | 'danger' | 'info';

export const WRITE_TONE_COLOR: Record<WriteTone, string> = {
  success: '#00ff9d',
  warning: '#ffb800',
  danger: '#ff4757',
  info: '#00d4ff',
};

export function messageOf(error: unknown): string | null {
  return error instanceof Error ? error.message : null;
}

/**
 * Classify a failed POST.
 *
 * Only the statuses this service uses to refuse a write before it is applied are
 * proof of refusal: 409 (writer conflict at admission), 422 (invalid/blocked
 * target) and the known 404 (missing case/exception/row). Any other response — a
 * 5xx, an unexpected 4xx, or no response at all — can arrive after the write
 * committed, so it is an unknown outcome, never a rejection.
 */
export function writeStateFromError(error: unknown): ActiveWriteState {
  if (error instanceof ApiError) {
    if (error.status === 409) return { kind: 'conflict', detail: error.message };
    if (error.status === 422) return { kind: 'blocked', detail: error.message };
    if (error.status === 404) return { kind: 'failed', detail: `404: ${error.message}` };
    return {
      kind: 'uncertain',
      detail: `The server answered ${error.status} (${error.message}); that is not proof this write was refused.`,
    };
  }
  // No HTTP response at all: the transport outcome is genuinely unknown.
  return { kind: 'uncertain', detail: messageOf(error) };
}

/**
 * States in which an ordinary POST is forbidden for this operation: an attempt is
 * in flight, the server acknowledged a write whose read failed, the outcome is
 * unknown, or a read reconciled it without proof. Only a deliberate submit from
 * idle/saved/stale/conflict/blocked/failed — or one explicitly confirmed retry —
 * may POST again.
 */
export function blocksOrdinaryPost(state: WriteState, recoveryPending: boolean): boolean {
  if (recoveryPending) return true;
  return (
    state.kind === 'pending' ||
    state.kind === 'refresh-failed' ||
    state.kind === 'uncertain' ||
    state.kind === 'reconciled'
  );
}

/**
 * An ack proves nothing unless it identifies the entry the server recorded. The
 * case-scoped write answers always carry the case `id`, so an ack naming a
 * different case — or naming no case at all — is ambiguous, not acknowledged.
 */
export function ackIdentifiesCase(ack: unknown, caseId: string): boolean {
  if (ack === null || typeof ack !== 'object') return false;
  const id = (ack as { id?: unknown }).id;
  return typeof id === 'string' && id === caseId;
}
