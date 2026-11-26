import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PollerHealth } from '../../providers/poller.js';
import type { MatchRepository, MatchView } from '../../repositories/match-repository.js';
import {
  commentaryQuerySchema,
  commentaryResponseSchema,
  errorSchema,
  listMatchesQuerySchema,
  matchListResponseSchema,
  matchParamsSchema,
  matchResponseSchema,
  providersResponseSchema,
  scoreResponseSchema,
} from '../../schemas/api.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import { ApiError } from '../errors.js';

export interface MatchRoutesOptions {
  matches: MatchRepository;
  /** Health of the poller for a provider match id, if this process polls it. */
  pollerHealth: (providerMatchId: string) => PollerHealth | null;
}

export const matchRoutes: FastifyPluginAsyncZod<MatchRoutesOptions> = async (
  app,
  { matches, pollerHealth },
) => {
  async function requireMatch(matchId: string): Promise<MatchView> {
    const match = await matches.findById(matchId);
    if (!match) throw new ApiError(404, 'MATCH_NOT_FOUND', `Unknown match "${matchId}"`);
    return match;
  }

  const errors = { 400: errorSchema, 404: errorSchema, 429: errorSchema, 503: errorSchema };
  const tags = ['matches'];

  // Clients must revalidate: a cached live score is a wrong score.
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-cache');
  });

  app.get(
    '/matches',
    {
      schema: {
        tags,
        summary: 'List matches',
        querystring: listMatchesQuerySchema,
        response: { 200: matchListResponseSchema, ...errors },
      },
    },
    async (request) => {
      const { limit, offset } = request.query;
      const result = await matches.list(request.query);
      return { data: result.matches, meta: { total: result.total, limit, offset } };
    },
  );

  app.get(
    '/matches/:matchId',
    {
      schema: {
        tags,
        summary: 'Get one match',
        params: matchParamsSchema,
        response: { 200: matchResponseSchema, ...errors },
      },
    },
    async (request) => ({ data: await requireMatch(request.params.matchId) }),
  );

  app.get(
    '/matches/:matchId/score',
    {
      schema: {
        tags,
        summary: 'Get the current score',
        description: 'Score fields are null until the primary provider sends a snapshot.',
        params: matchParamsSchema,
        response: { 200: scoreResponseSchema, ...errors },
      },
    },
    async (request) => {
      const { id, status, score, primaryProvider } = await requireMatch(request.params.matchId);
      return {
        data: {
          matchId: id,
          status,
          innings: score?.innings ?? null,
          runs: score?.runs ?? null,
          wickets: score?.wickets ?? null,
          overs: score?.overs ?? null,
          source: {
            provider: primaryProvider,
            sequence: score?.sequence ?? null,
            revision: score?.revision ?? null,
            providerTime: score?.providerTime ?? null,
            updatedAt: score?.updatedAt ?? null,
          },
        },
      };
    },
  );

  app.get(
    '/matches/:matchId/commentary',
    {
      schema: {
        tags,
        summary: 'List ball-by-ball commentary in sequence order',
        params: matchParamsSchema,
        querystring: commentaryQuerySchema,
        response: { 200: commentaryResponseSchema, ...errors },
      },
    },
    async (request) => {
      const { limit, order, cursor } = request.query;
      const after = cursor ? decodeCursor(cursor) : null;
      const { id, primaryProvider } = await requireMatch(request.params.matchId);
      const page = await matches.listCommentary(id, primaryProvider, { limit, order, after });
      return {
        data: page.items,
        meta: { limit, nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null },
      };
    },
  );

  app.get(
    '/matches/:matchId/providers',
    {
      schema: {
        tags,
        summary: 'Inspect what each provider has sent',
        params: matchParamsSchema,
        response: { 200: providersResponseSchema, ...errors },
      },
    },
    async (request) => {
      const { id } = await requireMatch(request.params.matchId);
      const states = await matches.providerStates(id);
      return {
        data: states.map((state) => ({
          ...state,
          polling: state.provider === 'provider-b' ? pollerHealth(state.providerMatchId) : null,
        })),
      };
    },
  );
};
