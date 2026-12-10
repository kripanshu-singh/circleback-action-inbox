import 'dotenv/config';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createLogger } from './logger.js';

const logger = createLogger();

function main(): void {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL);
  const app = createApp({ pool, config, logger });

  const server = app.listen(config.PORT, () => {
    logger.info('server.started', { port: config.PORT });
  });

  const shutdown = (signal: string) => {
    logger.info('server.stopping', { signal });
    server.close(async () => {
      await pool.end().catch(() => {});
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
