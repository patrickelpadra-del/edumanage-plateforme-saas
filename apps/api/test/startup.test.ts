import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { explain } from '../src/cli/startup.js';
import { adminUrl } from './urls.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const migrate = (admin: string) => new Promise<{ code: unknown; output: string }>((resolve) => {
  execFile(process.execPath, ['--import', 'tsx', 'src/cli/migrate.ts'], { cwd: root, env: { ...process.env, DATABASE_ADMIN_URL: admin, DATABASE_URL: 'postgres://edumanage_app:secret-app@localhost:1/x' } },
    (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }));
});
const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); }); });

describe('pannes de démarrage', () => {
  it('explique que PostgreSQL ne répond pas, sans trace technique ni mot de passe', async () => {
    const { code, output } = await migrate(`postgres://edumanage_owner:secret-admin@127.0.0.1:${await freePort()}/edumanage`);
    expect(code).toBe(1);
    expect(output).toContain('PostgreSQL ne répond pas');
    expect(output).not.toMatch(/secret-|node:internal|\n\s+at /);
  });
  it("explique que la base n'existe pas", async () => {
    const { code, output } = await migrate(adminUrl('base_qui_n_existe_pas'));
    expect(code).toBe(1);
    expect(output).toContain("n'existe pas");
  });
  it('laisse passer telle quelle une panne inconnue', () => {
    expect(explain(new Error('autre chose'))).toBeUndefined();
    expect(explain(undefined)).toBeUndefined();
  });
});
