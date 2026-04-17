/**
 * In-process job queue backed by the jobs table.
 *
 * Design rationale:
 *   - Jobs are stored in SQLite before being enqueued, so nothing is lost
 *     on restart: the startup recovery routine re-queues any PROCESSING jobs.
 *   - The queue is an EventEmitter; adding a job emits 'job:added' which
 *     triggers processNext() immediately rather than waiting for a poll tick.
 *   - Concurrency is capped via config.queue.concurrency (default: 3).
 *   - The queue never swallows errors — they are recorded in the jobs table.
 *
 * ADR note: for 500 concurrent extractions/min we would migrate to BullMQ +
 * Redis, which provides worker isolation across processes/hosts, durable
 * job state, and built-in retry scheduling. The current design's failure mode
 * is process crash losing in-flight PROCESSING jobs (mitigated by recovery).
 */
import EventEmitter from 'events';
import { getDb } from '../db';
import { processJob } from './worker';
import { config } from '../config';
import type { JobRow } from '../types';

class JobQueue extends EventEmitter {
  private activeJobs = 0;

  constructor(private readonly maxConcurrency: number) {
    super();
    this.on('job:added', () => this.processNext());
  }

  /** Notify the queue that a new job has been inserted into the DB. */
  notify(): void {
    this.emit('job:added');
  }

  private async processNext(): Promise<void> {
    if (this.activeJobs >= this.maxConcurrency) return;

    const db = getDb();

    // Claim the next QUEUED job atomically using a transaction
    const job = db.transaction(() => {
      const next = db
        .prepare(`
          SELECT * FROM jobs
          WHERE status = 'QUEUED'
          ORDER BY queued_at ASC
          LIMIT 1
        `)
        .get() as JobRow | undefined;

      if (!next) return null;

      db.prepare(`
        UPDATE jobs
        SET status = 'PROCESSING', started_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        WHERE id = ?
      `).run(next.id);

      return next;
    })();

    if (!job) return;

    this.activeJobs++;

    processJob(job)
      .catch((err: Error) => {
        // processJob already writes the FAILED record; this catches anything
        // that leaks through (e.g. DB errors in the worker itself).
        console.error(`[queue] Unhandled error for job ${job.id}:`, err.message);
        try {
          db.prepare(`
            UPDATE jobs
            SET status = 'FAILED', error_code = 'INTERNAL_ERROR',
                error_message = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
            WHERE id = ? AND status = 'PROCESSING'
          `).run(err.message, job.id);
        } catch {
          // If even the error update fails, nothing more we can do
        }
      })
      .finally(() => {
        this.activeJobs--;
        // Immediately try to pick up the next job
        this.processNext();
      });

    // Also try to fill remaining concurrency slots
    if (this.activeJobs < this.maxConcurrency) {
      this.processNext();
    }
  }

  /**
   * On startup, reset any jobs stuck in PROCESSING state (e.g. from a prior
   * crash) back to QUEUED so they are retried.
   */
  recover(): void {
    const db = getDb();
    const { changes } = db
      .prepare(`
        UPDATE jobs
        SET status = 'QUEUED', started_at = NULL
        WHERE status = 'PROCESSING'
      `)
      .run();

    if (changes > 0) {
      console.log(`[queue] Recovered ${changes} stuck job(s) → QUEUED`);
    }

    // Drain any pending QUEUED jobs from a prior run
    this.emit('job:added');
  }

  get pendingCount(): number {
    try {
      const row = getDb()
        .prepare(`SELECT COUNT(*) as cnt FROM jobs WHERE status IN ('QUEUED','PROCESSING')`)
        .get() as { cnt: number };
      return row.cnt;
    } catch {
      return 0;
    }
  }
}

export const queue = new JobQueue(config.queue.concurrency);
