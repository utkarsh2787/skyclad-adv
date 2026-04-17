import { Router } from 'express';
import { getDb } from '../db';
import { checkLlmHealth } from '../llm';
import { queue } from '../queue';
import { config } from '../config';

export const healthRouter = Router();

const startedAt = Date.now();

healthRouter.get('/', async (_req, res) => {
  // Database check: simple query
  let dbStatus: 'OK' | 'ERROR' = 'OK';
  try {
    getDb().prepare('SELECT 1').get();
  } catch {
    dbStatus = 'ERROR';
  }

  // LLM check: non-blocking, 5s timeout handled inside checkLlmHealth()
  let llmStatus: 'OK' | 'ERROR' = 'OK';
  try {
    const healthy = await checkLlmHealth();
    llmStatus = healthy ? 'OK' : 'ERROR';
  } catch {
    llmStatus = 'ERROR';
  }

  // Queue check: try reading pending count
  let queueStatus: 'OK' | 'ERROR' = 'OK';
  let pendingJobs = 0;
  try {
    pendingJobs = queue.pendingCount;
  } catch {
    queueStatus = 'ERROR';
  }

  const allOk = dbStatus === 'OK' && llmStatus === 'OK' && queueStatus === 'OK';

  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'OK' : 'DEGRADED',
    version: config.version,
    uptime: Math.floor((Date.now() - startedAt) / 1000),
    dependencies: {
      database: dbStatus,
      llmProvider: llmStatus,
      queue: queueStatus,
    },
    queue: {
      pendingJobs,
      concurrency: config.queue.concurrency,
      provider: config.llm.provider,
      model: config.llm.model,
    },
    timestamp: new Date().toISOString(),
  });
});
