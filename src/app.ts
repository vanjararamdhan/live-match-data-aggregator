import { randomUUID } from 'node:crypto';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type pg from 'pg';
import { registerErrorHandling } from './http/errors.js';
import { healthRoutes } from './http/routes/health.js';
import { matchRoutes, type MatchRoutesOptions } from './http/routes/matches.js';
import { webhookRoutes } from './http/routes/webhooks.js';
import { MatchRepository } from './repositories/match-repository.js';
import { IngestionService } from './services/ingestion-service.js';

export interface AppOptions {
  pool: pg.Pool;
  logger?: FastifyServerOptions['logger'];
  docsEnabled?: boolean;
  rateLimitPerMinute?: number;
  trustProxy?: boolean;
  pollerHealth?: MatchRoutesOptions['pollerHealth'];
}

/** Composition root of the HTTP layer. The caller owns the pool. */
export async function buildApp({
  pool,
  logger = false,
  docsEnabled = true,
  rateLimitPerMinute = 600,
  trustProxy = false,
  pollerHealth = () => null,
}: AppOptions) {
  const app = Fastify({
    logger,
    trustProxy,
    // Continue an existing trace when a proxy supplies one, otherwise start one.
    genReqId: (request) => {
      const supplied = request.headers['x-request-id'];
      return typeof supplied === 'string' && supplied.length > 0 && supplied.length <= 200
        ? supplied
        : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  await app.register(helmet, {
    // The service is run over plain HTTP locally; TLS belongs to the proxy in front.
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  });

  if (docsEnabled) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'Live Match Aggregator API',
          description: 'One consistent view of a cricket match fed by push and poll providers.',
          version: '1.0.0',
        },
      },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  await app.register(healthRoutes, { pool });

  await app.register(webhookRoutes, {
    prefix: '/api/v1',
    ingestion: new IngestionService(pool),
  });

  // Rate limiting protects the public reads only. Throttling provider pushes
  // would delay live data, so the webhook sits outside this scope.
  await app.register(
    async (reads) => {
      await reads.register(rateLimit, { max: rateLimitPerMinute, timeWindow: '1 minute' });
      await reads.register(matchRoutes, { matches: new MatchRepository(pool), pollerHealth });
    },
    { prefix: '/api/v1' },
  );

  return app;
}
