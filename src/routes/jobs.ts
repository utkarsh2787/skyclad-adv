import { Router } from 'express';
import { getDb } from '../db';
import { queue } from '../queue';
import { rowToExtractionResponse } from './sessions';
import type { ExtractionRow, JobRow } from '../types';

export const jobsRouter = Router();

// ─── GET /api/jobs/:jobId ─────────────────────────────────────────────────────

jobsRouter.get('/:jobId', (req, res) => {
  const db = getDb();
  const { jobId } = req.params;

  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as JobRow | undefined;
  if (!job) {
    res.status(404).json({ error: 'JOB_NOT_FOUND', message: 'Job not found' });
    return;
  }

  switch (job.status) {
    case 'QUEUED':
    case 'PROCESSING': {
      const queuePosition =
        job.status === 'QUEUED'
          ? ((
              db
                .prepare(`SELECT COUNT(*) as cnt FROM jobs WHERE status = 'QUEUED' AND queued_at <= ?`)
                .get(job.queued_at) as { cnt: number }
            ).cnt)
          : 0;

      res.json({
        jobId: job.id,
        sessionId: job.session_id,
        status: job.status,
        queuePosition,
        startedAt: job.started_at,
        estimatedCompleteMs: queuePosition * 6000,
      });
      break;
    }

    case 'COMPLETE': {
      const extraction = job.extraction_id
        ? (db.prepare('SELECT * FROM extractions WHERE id = ?').get(job.extraction_id) as ExtractionRow | undefined)
        : undefined;

      res.json({
        jobId: job.id,
        sessionId: job.session_id,
        status: 'COMPLETE',
        extractionId: job.extraction_id,
        result: extraction ? rowToExtractionResponse(extraction) : null,
        completedAt: job.completed_at,
      });
      break;
    }

    case 'FAILED': {
      res.json({
        jobId: job.id,
        sessionId: job.session_id,
        status: 'FAILED',
        error: job.error_code,
        message: job.error_message,
        extractionId: job.extraction_id,
        failedAt: job.completed_at,
        retryable: job.error_code === 'LLM_JSON_PARSE_FAIL' || job.error_code === 'LLM_TIMEOUT',
      });
      break;
    }

    default:
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unknown job status' });
  }
});

// ─── POST /api/jobs/:jobId/retry (bonus) ─────────────────────────────────────

jobsRouter.post('/:jobId/retry', (req, res) => {
  const db = getDb();
  const { jobId } = req.params;

  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as JobRow | undefined;
  if (!job) {
    res.status(404).json({ error: 'JOB_NOT_FOUND', message: 'Job not found' });
    return;
  }

  if (job.status !== 'FAILED') {
    res.status(409).json({
      error: 'JOB_NOT_RETRYABLE',
      message: `Job is in '${job.status}' state. Only FAILED jobs can be retried.`,
    });
    return;
  }

  // Reset the job to QUEUED for the worker to pick up
  db.prepare(`
    UPDATE jobs
    SET status = 'QUEUED',
        error_code = NULL,
        error_message = NULL,
        extraction_id = NULL,
        started_at = NULL,
        completed_at = NULL,
        queued_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
    WHERE id = ?
  `).run(jobId);

  queue.notify();

  const updated = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as JobRow;
  res.json({
    jobId: updated.id,
    status: updated.status,
    message: 'Job re-queued successfully',
    pollUrl: `/api/jobs/${jobId}`,
  });
});
