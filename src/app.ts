/**
 * Express application factory — separated from startup so tests can import
 * the app without triggering server.listen(), DB init, or queue recovery.
 */
import express from 'express';
import path from 'path';
import { extractRouter } from './routes/extract';
import { jobsRouter } from './routes/jobs';
import { sessionsRouter } from './routes/sessions';
import { healthRouter } from './routes/health';

export function createApp(): express.Application {
  const app = express();

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Serve the frontend UI
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use('/api/extract', extractRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/sessions', sessionsRouter);
  app.use('/api/health', healthRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Endpoint not found' });
  });

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[unhandled]', err);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected server error' });
  });

  return app;
}
