import { createHash } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { errorSchema, webhookResponseSchema } from '../../schemas/api.js';
import { pushEventSchema, toCommentaryItem, toSnapshot } from '../../schemas/provider.js';
import type { IngestionService } from '../../services/ingestion-service.js';

export const webhookRoutes: FastifyPluginAsyncZod<{ ingestion: IngestionService }> = async (
  app,
  { ingestion },
) => {
  app.post(
    '/webhooks/provider-a',
    {
      bodyLimit: 64 * 1024,
      schema: {
        tags: ['ingestion'],
        summary: 'Receive a Provider A event',
        description:
          '200 means the message is durably handled: do not resend it. After a 5xx, a timeout ' +
          'or no response, resend it with the same deliveryId.',
        body: pushEventSchema,
        response: {
          200: webhookResponseSchema,
          400: errorSchema,
          404: errorSchema,
          413: errorSchema,
          429: errorSchema,
          503: errorSchema,
        },
      },
    },
    async (request) => {
      const event = request.body;
      const outcome = await ingestion.ingestPush(
        {
          provider: event.provider,
          providerMatchId: event.providerMatchId,
          snapshot: event.snapshot ? toSnapshot(event.snapshot, event.occurredAt) : null,
          commentary: event.commentary
            ? [toCommentaryItem(event.commentary, event.occurredAt)]
            : [],
        },
        {
          deliveryId: event.deliveryId,
          // The parsed body has a fixed key order, so equal messages hash equally.
          payloadHash: createHash('sha256').update(JSON.stringify(event)).digest('hex'),
        },
      );

      const log = { deliveryId: event.deliveryId, matchId: outcome.matchId };
      if (outcome.status === 'duplicate') {
        if (outcome.samePayload) {
          request.log.info(log, 'duplicate delivery ignored');
        } else {
          request.log.warn(log, 'deliveryId reused with a different payload; ignored');
        }
        return { data: { deliveryId: event.deliveryId, status: outcome.status } };
      }
      const { status, score, commentary } = outcome;
      request.log.info({ ...log, score, commentary }, 'delivery processed');
      return { data: { deliveryId: event.deliveryId, status, score, commentary } };
    },
  );
};
