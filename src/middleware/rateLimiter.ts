/**
 * Token-bucket rate limiter — in-memory, per-IP.
 *
 * Each IP gets a bucket of `max` tokens that refills at `max / windowMs`
 * tokens per millisecond. Every request consumes 1 token. When the bucket
 * is empty the request is rejected with 429.
 *
 * Chosen over a fixed-window counter because token buckets allow short
 * bursts (good UX) while still enforcing the average rate over time.
 *
 * Trade-off: in-memory means the limit resets on process restart and does
 * not scale across multiple instances. For multi-instance deployments,
 * migrate to a Redis INCR + TTL counter (same interface, drop-in replacement).
 */
import type { Request, Response, NextFunction } from 'express';
import { config } from '../config';

interface Bucket {
  tokens: number;
  lastRefill: number;
}

const buckets = new Map<string, Bucket>();

const MAX_TOKENS = config.rateLimit.max;
const WINDOW_MS = config.rateLimit.windowMs;
const REFILL_RATE = MAX_TOKENS / WINDOW_MS; // tokens per millisecond

function getIp(req: Request): string {
  // Support X-Forwarded-For for deployments behind a reverse proxy
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress ?? 'unknown';
}

function consume(ip: string): { allowed: boolean; retryAfterMs: number } {
  const now = Date.now();
  let bucket = buckets.get(ip);

  if (!bucket) {
    bucket = { tokens: MAX_TOKENS, lastRefill: now };
    buckets.set(ip, bucket);
  }

  // Refill tokens proportional to elapsed time
  const elapsed = now - bucket.lastRefill;
  bucket.tokens = Math.min(MAX_TOKENS, bucket.tokens + elapsed * REFILL_RATE);
  bucket.lastRefill = now;

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  // How long until 1 token accumulates?
  const retryAfterMs = Math.ceil((1 - bucket.tokens) / REFILL_RATE);
  return { allowed: false, retryAfterMs };
}

// Periodically evict stale buckets to avoid unbounded memory growth.
// unref() ensures this timer does not keep the process alive (important for tests).
setInterval(() => {
  const cutoff = Date.now() - WINDOW_MS * 2;
  for (const [ip, bucket] of buckets) {
    if (bucket.lastRefill < cutoff) buckets.delete(ip);
  }
}, WINDOW_MS * 5).unref();

export function rateLimitExtract(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const ip = getIp(req);
  const { allowed, retryAfterMs } = consume(ip);

  if (allowed) {
    next();
    return;
  }

  const retryAfterSec = Math.ceil(retryAfterMs / 1000);
  res.setHeader('Retry-After', String(retryAfterSec));
  res.status(429).json({
    error: 'RATE_LIMITED',
    message: `Rate limit exceeded. Maximum ${MAX_TOKENS} requests per ${WINDOW_MS / 1000}s.`,
    retryAfterMs,
  });
}
