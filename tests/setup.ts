// Set test environment variables before any module imports
process.env.NODE_ENV = 'test';
process.env.LLM_PROVIDER = 'anthropic';
process.env.LLM_MODEL = 'claude-haiku-4-5-20251001';
process.env.LLM_API_KEY = 'test-key';
process.env.DATABASE_PATH = ':memory:';
process.env.UPLOAD_TEMP_DIR = '/tmp/smde-test-uploads';
process.env.WEBHOOK_SECRET = 'test-secret';
