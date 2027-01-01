// Parcours complets dans un vrai navigateur, sur une base jetable. Prérequis : npm run build, PostgreSQL, Playwright.
// Usage : npm run test:e2e            (tous les parcours)
//         npm run test:e2e -- appel   (seulement ceux dont le nom contient « appel »)
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { groups } from './parcours.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const pg = require('pg');
const root = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE = `http://localhost:${PORT}`;
const database = `edumanage_e2e_${randomBytes(5).toString('hex')}`;
const withDb = (url, name) => { const u = new URL(url); u.pathname = `/${name}`; return u.href; };

const owner = async (sql) => { const c = new pg.Client({ connectionString: withDb(process.env.DATABASE_ADMIN_URL, 'postgres') }); await c.connect(); await c.query(sql); await c.end(); };
const env = {
  ...process.env, NODE_ENV: 'development', PORT: String(PORT), PUBLIC_ORIGIN: BASE, ALLOW_SIGNUP: 'true', PAYMENT_PROVIDER: 'simulateur', PAYMENT_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MFA_SECRET_KEY: randomBytes(32).toString('hex'), WEB_DIST: `${root}apps/web/dist`,
  DATABASE_ADMIN_URL: withDb(process.env.DATABASE_ADMIN_URL, database), DATABASE_URL: withDb(process.env.DATABASE_URL, database),
};
const out = `${root}e2e/resultats`;
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });

await owner(`CREATE DATABASE ${database}`);
let server; let browser; let failures = 0; let checks = 0;
try {
  for (const script of ['migrate', 'seed']) execFileSync('npx', ['tsx', `src/cli/${script}.ts`], { cwd: `${root}apps/api`, env, stdio: ['ignore', 'ignore', 'inherit'] });
  server = spawn(process.execPath, ['dist/server.js'], { cwd: `${root}apps/api`, env, stdio: ['ignore', 'pipe', 'inherit'] });
  let log = ''; server.stdout.on('data', (d) => { log += d; });
  for (let i = 0; ; i++) {
    if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) break;
    if (i > 50) throw new Error(`Le serveur ne répond pas.\n${log.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch();

  const only = process.argv[2];
  await Promise.all(Object.entries(groups).filter(([name]) => !only || name.includes(only)).map(async ([name, scenario]) => {
    const contexts = []; const problems = []; const done = [];
    const tools = {
      BASE,
      check(label, ok) { checks++; if (ok) done.push(label); else throw new Error(`Échec : ${label}`); },
      async open(options = {}) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'fr-FR', timezoneId: 'Africa/Kinshasa', serviceWorkers: 'block', ...options });
        ctx.setDefaultTimeout(10_000); contexts.push(ctx);
        const page = await ctx.newPage();
        page.on('pageerror', (e) => problems.push(`exception : ${e.message}`));
        page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(`CSP : ${m.text()}`); });
        page.on('response', (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
        return page;
      },
      async login(identifier, options = {}, school = 'institut-horizon', password = 'Demo-Ecole-2026') {
        const page = await tools.open(options);
        await page.goto(`${BASE}/connexion`);
        await page.fill('[name=school]', school); await page.fill('[name=identifier]', identifier); await page.fill('[name=password]', password);
        await page.click('button[type=submit]');
        await page.waitForSelector('.page-heading');
        return page;
      },
      shot: (page, file) => page.screenshot({ path: `${out}/${file}.png`, fullPage: true }),
    };
    try {
      await scenario(tools);
      if (problems.length) throw new Error(problems.join('\n    '));
      console.log(`✓ ${name} (${done.length} vérifications)`);
    } catch (e) {
      failures++;
      console.log(`✗ ${name}\n    ${e.message.split('\n').slice(0, 8).join('\n    ')}\n    Déjà validé : ${done.join(' ; ') || 'rien'}${problems.length ? `\n    ${problems.join('\n    ')}` : ''}`);
      for (const [i, ctx] of contexts.entries()) for (const p of ctx.pages()) await p.screenshot({ path: `${out}/echec-${name.replace(/\W+/g, '-')}-${i}.png` }).catch(() => undefined);
    } finally {
      for (const ctx of contexts) await ctx.close();
    }
  }));
  const errors = log.split('\n').filter((l) => l.includes('"level":50'));
  if (errors.length) { failures++; console.log(`✗ Erreurs dans le journal du serveur :\n${errors.slice(0, 3).join('\n').slice(0, 1500)}`); }
} finally {
  await browser?.close();
  if (server) { server.kill(); await new Promise((r) => server.on('exit', r)); }
  await owner(`DROP DATABASE ${database} WITH (FORCE)`);
}
console.log(failures ? `${failures} parcours en échec.` : `Tous les parcours passent (${checks} vérifications).`);
process.exit(failures ? 1 : 0);
