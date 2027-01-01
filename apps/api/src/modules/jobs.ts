import type { App } from '../core/http.js';
import { settlePending } from './finance.js';

/** Tâches périodiques. Chacune est sans danger si plusieurs instances l'exécutent. */
export function startJobs(app: App): () => void {
  const run = (name: string, seconds: number, job: () => Promise<unknown>) => {
    const timer = setInterval(() => void job().catch((err: unknown) => app.server.log.error({ err, job: name }, 'tâche échouée')), seconds * 1000);
    timer.unref();
    return timer;
  };
  const { provider } = app;
  const timers = [
    ...(provider ? [run('paiements-en-attente', provider.simulated ? 5 : 30, () => settlePending(app, provider))] : []),
    run('nettoyage-connexions', 3600, () => app.database.lookup("DELETE FROM login_attempts WHERE updated_at < now() - interval '2 days'")),
  ];
  return () => timers.forEach(clearInterval);
}
