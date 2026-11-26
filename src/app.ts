import express, { type NextFunction, type Request, type Response } from 'express';
import { HttpError } from './errors';
import matchesRouter from './routes/matches';
import webhooksRouter from './routes/webhooks';

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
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
