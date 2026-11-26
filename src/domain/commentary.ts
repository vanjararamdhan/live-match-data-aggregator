import type { CommentaryItem } from './types.js';

/**
 * Reduces a batch to one item per ball (the highest revision; the first one seen
 * wins a tie) and orders it by ballId.
 *
 * Two reasons: a single `INSERT ... ON CONFLICT` cannot touch the same row twice,
 * and a stable write order stops concurrent batches from deadlocking.
 */
export function latestPerBall(items: readonly CommentaryItem[]): CommentaryItem[] {
  const latest = new Map<string, CommentaryItem>();
  for (const item of items) {
    const current = latest.get(item.ballId);
    if (!current || item.revision > current.revision) {
      latest.set(item.ballId, item);
    }
  }
  return [...latest.values()].sort((a, b) => (a.ballId < b.ballId ? -1 : 1));
}
