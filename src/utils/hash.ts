import crypto from 'crypto';
import fs from 'fs';

/**
 * Compute the SHA-256 hex digest of a file on disk.
 * Used for deduplication: same hash in the same session → return existing record.
 */
export function hashFile(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Compute the HMAC-SHA256 signature for webhook payloads.
 */
export function hmacSignature(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}
