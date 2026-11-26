import { z } from 'zod';
import { MATCH_STATUSES, type Ball, type ProviderUpdate, type Snapshot } from './types';

const MAX_INT = 2147483647; // MySQL INT

const id = z.string().min(1).max(64);
const sequence = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const revision = z.number().int().min(1).max(MAX_INT);
const count = z.number().int().min(0).max(MAX_INT);
const timestamp = z.iso.datetime({ offset: true });

const snapshotSchema = z.object({
  sequence,
  revision,
  status: z.enum(MATCH_STATUSES),
  innings: z.number().int().min(1).max(MAX_INT),
  runs: count,
  wickets: count,
  overs: z.string().min(1).max(20),
});

const ballSchema = z.object({
  ballId: z.string().min(1).max(100),
  sequence,
  revision,
  innings: z.number().int().min(1).max(MAX_INT),
  // Descriptive only, never checked against overs.
  over: z.number().int().min(-MAX_INT).max(MAX_INT),
  ball: z.number().int().min(-MAX_INT).max(MAX_INT),
  text: z.string().max(5000),
});

// ---- Provider A: webhook body ----

export const pushEventSchema = z
  .object({
    provider: z.literal('provider-a'),
    deliveryId: z.string().min(1).max(100),
    occurredAt: timestamp,
    providerMatchId: id,
    snapshot: snapshotSchema.optional(),
    commentary: ballSchema.optional(),
  })
  .refine((event) => event.snapshot || event.commentary, {
    message: 'Event must contain a snapshot, commentary, or both',
  });

export type PushEvent = z.infer<typeof pushEventSchema>;

export function pushEventToUpdate(event: PushEvent): ProviderUpdate {
  return {
    provider: 'provider-a',
    providerMatchId: event.providerMatchId,
    snapshot: event.snapshot ? { ...event.snapshot, providerTime: event.occurredAt } : null,
    balls: event.commentary ? [{ ...event.commentary, occurredAt: event.occurredAt }] : [],
  };
}

// ---- Provider B: poll responses ----

export const pollScoreSchema = z.object({
  provider: z.literal('provider-b'),
  providerMatchId: id,
  snapshot: snapshotSchema.extend({ asOf: timestamp.optional() }),
});

export const pollCommentarySchema = z.object({
  provider: z.literal('provider-b'),
  providerMatchId: id,
  items: z.array(ballSchema.extend({ occurredAt: timestamp.optional() })).max(5000),
});

export function pollSnapshot(body: z.infer<typeof pollScoreSchema>): Snapshot {
  const { asOf, ...snapshot } = body.snapshot;
  return { ...snapshot, providerTime: asOf ?? null };
}

export function pollBalls(body: z.infer<typeof pollCommentarySchema>): Ball[] {
  return body.items.map((item) => ({ ...item, occurredAt: item.occurredAt ?? null }));
}
