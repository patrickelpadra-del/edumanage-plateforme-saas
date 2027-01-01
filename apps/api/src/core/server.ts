import { existsSync } from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import { Database } from './db.js';
import { AppError, forbidden } from './errors.js';
import { COOKIE, type App } from './http.js';
import { sha256 } from './security.js';
import { registerModules } from '../modules/index.js';

const UNIQUE_MESSAGES: Array<[string, string]> = [
  ['users_school_id_phone', 'Ce numéro de téléphone est déjà utilisé par un autre compte.'],
  ['users_school_id_email', 'Cette adresse e-mail est déjà utilisée par un autre compte.'],
  ['users_school_id_username', 'Cet identifiant est déjà utilisé.'],
  ['students_school_id_matricule', 'Ce matricule est déjà attribué.'],
  ['classes_', "Une classe porte déjà ce nom pour cette année."],
  ['subjects_', 'Cette matière existe déjà.'],
  ['academic_years_', 'Cette année scolaire existe déjà.'],
  ['one_active_enrollment', 'Cet élève est déjà inscrit dans une classe cette année.'],
  ['class_subjects_', 'Cette matière est déjà programmée dans cette classe.'],
];

export async function buildApp(config: Config): Promise<App> {
  const server: FastifyInstance = Fastify({
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
    routerOptions: { maxParamLength: 100 },
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: 'info',
            // Ni corps, ni cookies, ni paramètres d'URL dans les journaux.
            serializers: {
              req: (req) => ({ method: req.method, path: req.url?.split('?')[0], id: req.id }),
              res: (res) => ({ statusCode: res.statusCode }),
            },
          },
  });
  const database = new Database(config.DATABASE_URL, config.DATABASE_POOL_SIZE);
  server.addHook('onClose', () => database.close());
  const app: App = { server, config, database, provider: null, routes: [] };

  await server.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], fontSrc: ["'self'"], imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"], workerSrc: ["'self'"], manifestSrc: ["'self'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: config.NODE_ENV === 'production' ? { maxAge: 31_536_000, includeSubDomains: false } : false,
  });
  await server.register(cookie);
  await server.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    // Les opérateurs mobiles partagent une adresse IP entre de nombreux abonnés : on compte par session quand il y en a une.
    // Les fichiers de l'application ne comptent pas : une école entière peut l'ouvrir en même temps derrière une seule adresse.
    // On compare la route reconnue, pas l'adresse reçue : « /%61pi/… » reste comptée comme l'API.
    allowList: (req) => req.routeOptions.url === '/*',
    keyGenerator: (req) => (req.cookies[COOKIE] ? sha256(req.cookies[COOKIE]) : req.ip),
    errorResponseBuilder: () => new AppError(429, 'trop_de_requetes', 'Trop de requêtes. Patientez une minute puis réessayez.'),
  });

  // Anti-CSRF : un formulaire d'un autre site ne peut pas poser cet en-tête, et CORS n'est jamais ouvert.
  server.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api')) reply.header('cache-control', 'no-store');
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.url.startsWith('/api/webhooks/')) return;
    const origin = req.headers.origin;
    if (req.headers['x-edumanage'] !== '1' || (origin && origin !== config.PUBLIC_ORIGIN)) throw forbidden('Origine de la requête refusée.');
  });

  server.setErrorHandler((error: Error & { statusCode?: number; code?: string; constraint?: string }, req, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.status).send({ code: error.code, message: error.message, details: error.details });
    }
    if (error instanceof ZodError) {
      const fields = error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      return reply.status(400).send({ code: 'requete_invalide', message: 'Certaines informations sont manquantes ou incorrectes.', details: fields });
    }
    if (error.code === '23505') {
      const message = UNIQUE_MESSAGES.find(([k]) => error.constraint?.startsWith(k))?.[1] ?? 'Cet élément existe déjà.';
      return reply.status(409).send({ code: 'doublon', message });
    }
    if (error.code === '23P01') {
      return reply.status(409).send({ code: 'horaire_conflit', message: "Une autre personne vient de placer un cours à cette heure. Rechargez l'emploi du temps." });
    }
    if (error.code === '23503') {
      return reply.status(409).send({ code: 'reference', message: 'Opération impossible : un élément lié est introuvable ou encore utilisé.' });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.status(error.statusCode).send({ code: 'requete_invalide', message: 'Requête invalide.' });
    }
    req.log.error({ err: error }, 'erreur interne');
    return reply.status(500).send({ code: 'erreur_interne', message: 'Une erreur est survenue. Réessayez dans un instant.' });
  });

  app.provider = registerModules(app).provider;

  const dist = config.WEB_DIST && path.resolve(config.WEB_DIST);
  if (dist && existsSync(path.join(dist, 'index.html'))) {
    await server.register(fastifyStatic, {
      root: dist,
      setHeaders: (res, file) => {
        const hashed = file.includes(`${path.sep}assets${path.sep}`);
        res.header('cache-control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  server.setNotFoundHandler((req, reply) => {
    if (dist && req.method === 'GET' && !req.url.startsWith('/api') && !path.extname(req.url.split('?')[0]!)) return reply.sendFile('index.html');
    return reply.status(404).send({ code: 'introuvable', message: 'Page introuvable.' });
  });
  return app;
}
