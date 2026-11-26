import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';

const healthSchema = z.object({ status: z.enum(['ok', 'unavailable']) });

export const healthRoutes: FastifyPluginAsyncZod<{ pool: pg.Pool }> = async (app, { pool }) => {
  app.get(
    '/health/live',
    {
      logLevel: 'warn',
      schema: { tags: ['health'], response: { 200: healthSchema } },
    },
    async () => ({ status: 'ok' as const }),
  );

  // A provider outage does not make the service unready: it still serves stored data.
  app.get(
    '/health/ready',
    {
      logLevel: 'warn',
      schema: { tags: ['health'], response: { 200: healthSchema, 503: healthSchema } },
    },
    async (request, reply) => {
      try {
        await pool.query('SELECT 1');
        return { status: 'ok' as const };
      } catch (error) {
        request.log.error({ err: error }, 'readiness check failed');
        return reply.status(503).send({ status: 'unavailable' as const });
      }
    },
  );
};
