import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, expect } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import type { App, Role } from '../src/core/http.js';
import { hashPassword } from '../src/core/security.js';
import { buildApp } from '../src/core/server.js';
import { adminUrl, appUrl, TEMPLATE } from './urls.js';

export const PASSWORD = 'Soleil-Vert-88';
export const WEBHOOK_SECRET = 'secret-de-test-secret-de-test-0123';
const passwordHash = hashPassword(PASSWORD);

export interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Record<string, unknown>;
}

let clientSeq = 0;
/** Client HTTP avec son propre cookie de session, comme un navigateur. */
export class Client {
  cookie = '';
  /** Chaque client a sa propre adresse, comme des téléphones différents. */
  private readonly address = `10.${++clientSeq >> 16}.${(clientSeq >> 8) & 255}.${clientSeq & 255}`;
  userId = '';
  constructor(private readonly app: App) {}

  async call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await this.app.server.inject({
      method: method as 'GET', url: `/api${url}`, remoteAddress: this.address,
      headers: { 'x-edumanage': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    const set = res.cookies.find((c) => c.name === 'edumanage_session');
    if (set) this.cookie = set.value ? `edumanage_session=${set.value}` : '';
    return { status: res.statusCode, body: String(res.headers['content-type']).includes('json') ? JSON.parse(res.body) : null, headers: res.headers };
  }
  get = (url: string) => this.call('GET', url);
  post = (url: string, body: unknown = {}) => this.call('POST', url, body);
  put = (url: string, body: unknown) => this.call('PUT', url, body);
  patch = (url: string, body: unknown) => this.call('PATCH', url, body);
  del = (url: string) => this.call('DELETE', url);

  /** Appel qui doit réussir ; renvoie directement le corps. */
  async ok(method: 'get' | 'post' | 'put' | 'patch' | 'del', url: string, body?: unknown) {
    const res = method === 'get' || method === 'del' ? await this[method](url) : await this[method](url, body ?? {});
    expect(res.status, `${method} ${url} → ${JSON.stringify(res.body)}`).toBe(200);
    return res.body;
  }
}

export interface World {
  app: App;
  owner: pg.Pool;
  school(code: string): Promise<{ id: string; code: string; admin: Client; user(role: Role | Role[], name: string): Promise<Client> }>;
  anonymous(): Client;
}

let phoneSeq = 810_000_000;
export const nextPhone = () => `+243${phoneSeq++}`;

export async function createWorld(env: Record<string, string> = {}): Promise<World> {
  const name = `edumanage_vitest_${randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: adminUrl('postgres') });
  await root.connect();
  await root.query('SELECT pg_advisory_lock(724002)'); // un modèle ne se copie que par un seul client à la fois
  await root.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
  await root.end();

  const app = await buildApp(loadConfig({
    NODE_ENV: 'test', DATABASE_URL: appUrl(name), PUBLIC_ORIGIN: 'http://localhost:5173', DATABASE_POOL_SIZE: '6',
    PAYMENT_PROVIDER: 'simulateur', PAYMENT_WEBHOOK_SECRET: WEBHOOK_SECRET, ALLOW_SIGNUP: 'true', MFA_SECRET_KEY: 'cle-de-test-cle-de-test-cle-de-test', ...env,
  }));
  await app.server.ready();
  const owner = new pg.Pool({ connectionString: adminUrl(name), max: 2 });
  afterAll(async () => {
    await app.server.close();
    await owner.end();
  });

  return {
    app, owner,
    anonymous: () => new Client(app),
    async school(code) {
      const id = (await owner.query("INSERT INTO schools (code, name, status) VALUES ($1, $2, 'active') RETURNING id", [code, `École ${code}`])).rows[0].id as string;
      const user = async (role: Role | Role[], fullName: string) => {
        const phone = nextPhone();
        const client = new Client(app);
        client.userId = (await owner.query("INSERT INTO users (school_id, full_name, phone, password_hash, status) VALUES ($1,$2,$3,$4,'active') RETURNING id", [id, fullName, phone, await passwordHash])).rows[0].id;
        for (const r of [role].flat()) {
          await owner.query('INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,$3)', [id, client.userId, r]);
          if (r === 'teacher') await owner.query('INSERT INTO teachers (school_id, user_id) VALUES ($1,$2)', [id, client.userId]);
          if (r === 'parent') await owner.query('INSERT INTO parents (school_id, user_id) VALUES ($1,$2)', [id, client.userId]);
        }
        await client.ok('post', '/auth/login', { schoolCode: code, identifier: phone, password: PASSWORD });
        return client;
      };
      return { id, code, admin: await user('admin', 'Direction Test'), user };
    },
  };
}

export { randomUUID as uuid };
