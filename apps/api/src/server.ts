import './cli/env.js';
import { explain } from './cli/startup.js';
import { loadConfig } from './core/config.js';
import { buildApp } from './core/server.js';
import { startJobs } from './modules/jobs.js';

const config = loadConfig();
const app = await buildApp(config);
// En développement, signale tout de suite une base absente ou vide. En production, le serveur démarre et réessaie seul.
if (config.NODE_ENV === 'development') {
  await app.database.pool.query('SELECT 1 FROM schools LIMIT 1').catch((error: unknown) => console.error(`\n${explain(error) ?? String(error)}\n`));
}
const stopJobs = startJobs(app);
await app.server.listen({ host: config.HOST, port: config.PORT });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopJobs();
    void app.server.close().then(() => process.exit(0));
  });
}
