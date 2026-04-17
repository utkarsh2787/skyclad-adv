import dotenv from 'dotenv';

dotenv.config();

function requireEnv(name: string, fallback?: string): string {
  const val = process.env[name] ?? fallback;
  if (val === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

export const config = {
  port: parseInt(process.env.PORT ?? '3000', 10),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  version: '1.0.0',

  database: {
    path: process.env.DATABASE_PATH ?? './data/smde.db',
  },

  llm: {
    provider: (process.env.LLM_PROVIDER ?? 'anthropic') as
      | 'anthropic'
      | 'gemini'
      | 'openai'
      | 'groq'
      | 'mistral',
    model: process.env.LLM_MODEL ?? 'claude-haiku-4-5-20251001',
    apiKey: requireEnv('LLM_API_KEY', 'not-set'),
    baseUrl: process.env.LLM_BASE_URL ?? undefined,
    timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS ?? '30000', 10),
  },

  upload: {
    maxSizeBytes: parseInt(process.env.UPLOAD_MAX_SIZE_MB ?? '10', 10) * 1024 * 1024,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    tempDir: process.env.UPLOAD_TEMP_DIR ?? './tmp/uploads',
  },

  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? '60000', 10),
    max: parseInt(process.env.RATE_LIMIT_MAX ?? '10', 10),
  },

  queue: {
    concurrency: parseInt(process.env.QUEUE_CONCURRENCY ?? '3', 10),
  },

  webhook: {
    secret: process.env.WEBHOOK_SECRET ?? 'smde-webhook-secret',
  },

  promptVersion: 'v1.0.0',
} as const;
