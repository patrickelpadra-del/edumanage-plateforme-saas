// Lance l'API (port 3000) et l'interface avec rechargement (port 5173), après avoir vérifié que le démarrage est possible.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const refuse = (text) => { console.error(`\n${text}\n`); process.exit(1); };
const busy = (port, host) => new Promise((resolve) => {
  const socket = connect({ port, host, timeout: 1000 });
  const done = (value) => { socket.destroy(); resolve(value); };
  socket.once('connect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false));
});

if (!existsSync(join(root, '.env')) && !process.env.DATABASE_URL) refuse('Le fichier .env manque. Lancez d’abord « npm run installer ».');
if (!existsSync(join(root, 'node_modules'))) refuse('Les dépendances manquent. Lancez d’abord « npm install ».');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
for (const port of [Number(process.env.PORT || 3000), 5173]) {
  if (await busy(port, '127.0.0.1') || await busy(port, '::1')) refuse(`Le port ${port} est déjà utilisé, sans doute par une autre fenêtre où EduManage tourne. Fermez-la, puis relancez.`);
}

// Programmes lancés directement, sans passer par npm : les arrêter arrête bien tout.
const run = (workspace, script, ...args) => spawn(process.execPath, [script, ...args], { cwd: join(root, workspace), stdio: 'inherit' });
const web = createRequire(join(root, 'apps/web/package.json'));
const children = [
  run('apps/api', createRequire(join(root, 'apps/api/package.json')).resolve('tsx/cli'), 'watch', 'src/server.ts'),
  run('apps/web', join(dirname(web.resolve('vite/package.json')), 'bin/vite.js')),
];
let stopping = false;
const stop = (code) => { if (stopping) return; stopping = true; process.exitCode = code; for (const c of children) c.kill(); };
for (const c of children) c.on('exit', (code) => stop(code ?? 1));
process.on('SIGINT', () => stop(0)); process.on('SIGTERM', () => stop(0));
