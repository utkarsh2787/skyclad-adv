import { hmacSignature } from './hash';
import { config } from '../config';

/**
 * Delivers an async job result to a caller-provided webhookUrl.
 * Signs the payload with HMAC-SHA256 using WEBHOOK_SECRET so the receiver
 * can verify authenticity without shared sessions.
 *
 * Failures are logged but never re-thrown — webhook delivery is best-effort.
 * A production system would add retries with exponential backoff here.
 */
export async function deliverWebhook(
  webhookUrl: string,
  payload: unknown,
): Promise<void> {
  const body = JSON.stringify(payload);
  const signature = hmacSignature(body, config.webhook.secret);

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SMDE-Signature': `sha256=${signature}`,
        'X-SMDE-Version': config.version,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      console.warn(
        `[webhook] Delivery to ${webhookUrl} returned HTTP ${response.status}`,
      );
    }
  } catch (err) {
    console.error(`[webhook] Delivery to ${webhookUrl} failed:`, (err as Error).message);
  }
}
