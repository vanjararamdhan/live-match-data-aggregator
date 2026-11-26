import { z } from 'zod';
import { MATCH_STATUSES, type CommentaryItem, type ScoreSnapshot } from '../domain/types.js';

const MAX_INT = 2_147_483_647;

/** PostgreSQL cannot store NUL, and lone surrogates would be silently rewritten. */
const storableString = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\u0000') && value.isWellFormed(), {
      message: 'must be well-formed Unicode without NUL characters',
    });

export const identifierSchema = storableString(200).min(1);

const sequenceSchema = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const revisionSchema = z.int().min(1).max(MAX_INT);
const countSchema = z.int().min(0).max(MAX_INT);
const descriptiveIntSchema = z.int().min(-MAX_INT).max(MAX_INT);
const timestampSchema = z.iso.datetime({ offset: true });

const snapshotSchema = z.object({
  sequence: sequenceSchema,
  revision: revisionSchema,
  status: z.enum(MATCH_STATUSES),
  innings: z.int().min(1).max(MAX_INT),
  runs: countSchema,
  wickets: countSchema,
  overs: storableString(32),
});

const commentarySchema = z.object({
  ballId: identifierSchema,
  sequence: sequenceSchema,
  revision: revisionSchema,
  innings: z.int().min(1).max(MAX_INT),
  over: descriptiveIntSchema,
  ball: descriptiveIntSchema,
  text: storableString(5_000),
});

/** Provider A webhook body. Unknown fields are ignored. */
export const pushEventSchema = z
  .object({
    provider: z.literal('provider-a'),
    deliveryId: identifierSchema,
    occurredAt: timestampSchema,
    providerMatchId: identifierSchema,
    snapshot: snapshotSchema.optional(),
    commentary: commentarySchema.optional(),
  })
  .refine((event) => event.snapshot !== undefined || event.commentary !== undefined, {
    message: 'at least one of "snapshot" or "commentary" is required',
  });
export type PushEvent = z.infer<typeof pushEventSchema>;

/** Provider B score response. */
export const pollScoreSchema = z.object({
  provider: z.literal('provider-b'),
  providerMatchId: identifierSchema,
  snapshot: snapshotSchema.extend({ asOf: timestampSchema.optional() }),
});
export type PollScoreResponse = z.infer<typeof pollScoreSchema>;

/** Provider B commentary response: the full list, every time. */
export const pollCommentarySchema = z.object({
  provider: z.literal('provider-b'),
  providerMatchId: identifierSchema,
  items: z.array(commentarySchema.extend({ occurredAt: timestampSchema.optional() })).max(5_000),
});
export type PollCommentaryResponse = z.infer<typeof pollCommentarySchema>;

export function toSnapshot(
  raw: z.infer<typeof snapshotSchema>,
  providerTime: string | undefined,
): ScoreSnapshot {
  const { sequence, revision, status, innings, runs, wickets, overs } = raw;
  return {
    sequence,
    revision,
    status,
    innings,
    runs,
    wickets,
    overs,
    providerTime: providerTime ?? null,
  };
}

export function toCommentaryItem(
  raw: z.infer<typeof commentarySchema>,
  occurredAt: string | undefined,
): CommentaryItem {
  const { ballId, sequence, revision, innings, over, ball, text } = raw;
  return {
    ballId,
    sequence,
    revision,
    innings,
    over,
    ball,
    text,
    occurredAt: occurredAt ?? null,
  };
}
