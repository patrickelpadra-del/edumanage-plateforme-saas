import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import { buildApp } from '../src/core/server.js';
import { createWorld } from './world.js';

const world = await createWorld();
const dist = mkdtempSync(path.join(tmpdir(), 'edumanage-web-'));
writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>EduManage</title>');
writeFileSync(path.join(dist, 'app.js'), '// application');
const app = await buildApp({ ...world.app.config, WEB_DIST: dist } satisfies ReturnType<typeof loadConfig>);
afterAll(async () => { await app.server.close(); rmSync(dist, { recursive: true }); });

const visit = async (url: string, remoteAddress: string, times: number) => {
  const seen = new Set<number>();
  for (let i = 0; i < times; i++) seen.add((await app.server.inject({ url, remoteAddress })).statusCode);
  return [...seen];
};

it('laisse toute une école ouvrir l’application derrière une seule adresse', async () => {
  expect(await visit('/app.js', '10.99.0.1', 350)).toEqual([200]);
  expect(await visit('/connexion', '10.99.0.1', 350)).toEqual([200]);
});
it('limite toujours l’API, même avec une adresse déguisée', async () => {
  expect(await visit('/api/auth/me', '10.99.0.2', 301)).toEqual([401, 429]);
  expect(await visit('/%61pi/auth/me', '10.99.0.3', 301)).toEqual([401, 429]);
});
