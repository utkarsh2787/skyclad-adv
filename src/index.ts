import { config } from './config';
import { initDb } from './db';
import { queue } from './queue';
import { createApp } from './app';

const app = createApp();

async function start(): Promise<void> {
  initDb();
  console.log(`[db] SQLite ready at ${config.database.path}`);

  queue.recover();

  app.listen(config.port, () => {
    console.log(
      `[server] SMDE v${config.version} listening on port ${config.port} (${config.nodeEnv})`,
    );
    console.log(
      `[llm] Provider: ${config.llm.provider} | Model: ${config.llm.model}`,
    );
  });
}

start().catch((err: Error) => {
  console.error('[startup] Fatal error:', err.message);
  process.exit(1);
});

export default app;
