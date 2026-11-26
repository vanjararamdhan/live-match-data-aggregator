import { z } from 'zod';
import { MATCH_STATUSES, PROVIDER_IDS } from '../domain/types.js';

const status = z.enum(MATCH_STATUSES);
const provider = z.enum(PROVIDER_IDS);

export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    requestId: z.string(),
  }),
});

const scoreSchema = z.object({
  sequence: z.number(),
  revision: z.number(),
  status,
  innings: z.number(),
  runs: z.number(),
  wickets: z.number(),
  overs: z.string(),
  providerTime: z.string().nullable(),
  updatedAt: z.string(),
});

const matchSchema = z.object({
  id: z.string(),
  name: z.string(),
  primaryProvider: provider,
  status,
  score: scoreSchema.nullable(),
});

export const matchParamsSchema = z.object({ matchId: z.string().min(1).max(200) });

export const listMatchesQuerySchema = z.object({
  status: status.optional(),
  sort: z.enum(['id', 'name']).default('id'),
  order: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export const commentaryQuerySchema = z.object({
  order: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(1_000).default(1_000),
  cursor: z.string().min(1).max(1_000).optional(),
});

export const matchListResponseSchema = z.object({
  data: z.array(matchSchema),
  meta: z.object({ total: z.number(), limit: z.number(), offset: z.number() }),
});

export const matchResponseSchema = z.object({ data: matchSchema });

export const scoreResponseSchema = z.object({
  data: z.object({
    matchId: z.string(),
    status,
    innings: z.number().nullable(),
    runs: z.number().nullable(),
    wickets: z.number().nullable(),
    overs: z.string().nullable(),
    source: z.object({
      provider,
      sequence: z.number().nullable(),
      revision: z.number().nullable(),
      providerTime: z.string().nullable(),
      updatedAt: z.string().nullable(),
    }),
  }),
});

export const commentaryResponseSchema = z.object({
  data: z.array(
    z.object({
      ballId: z.string(),
      sequence: z.number(),
      revision: z.number(),
      innings: z.number(),
      over: z.number(),
      ball: z.number(),
      text: z.string(),
      occurredAt: z.string().nullable(),
      updatedAt: z.string(),
    }),
  ),
  meta: z.object({ limit: z.number(), nextCursor: z.string().nullable() }),
});

export const providersResponseSchema = z.object({
  data: z.array(
    z.object({
      provider,
      providerMatchId: z.string(),
      isPrimary: z.boolean(),
      score: scoreSchema.nullable(),
      balls: z.number(),
      polling: z
        .object({
          lastSuccessAt: z.string().nullable(),
          lastFailureAt: z.string().nullable(),
          lastError: z.string().nullable(),
          consecutiveFailures: z.number(),
        })
        .nullable(),
    }),
  ),
});

export const webhookResponseSchema = z.object({
  data: z.object({
    deliveryId: z.string(),
    status: z.enum(['processed', 'duplicate']),
    score: z.enum(['applied', 'stale', 'absent']).optional(),
    commentary: z.object({ received: z.number(), applied: z.number() }).optional(),
  }),
});
