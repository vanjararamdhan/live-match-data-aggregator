import express, { type NextFunction, type Request, type Response } from 'express';
import { HttpError } from './errors';
import matchesRouter from './routes/matches';
import webhooksRouter from './routes/webhooks';

<<<<<<< HEAD
export function createApp() {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
=======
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
>>>>>>> 40a693553fd53ee4205afb273fdf799575d9f121
  });

  app.use('/webhooks', webhooksRouter);
  app.use('/matches', matchesRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  // Express 5 sends errors thrown in async handlers here automatically.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    // Errors from express.json(), e.g. a body that isn't valid JSON (400) or is too big (413).
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: (err as Error).message });
      return;
    }
    console.error('[app] unexpected error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
