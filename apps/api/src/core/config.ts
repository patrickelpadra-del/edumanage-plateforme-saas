import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().default(3000),
  /** Connexion du rôle applicatif, soumis à l'isolation (RLS). */
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  /** Adresse publique : liens d'activation et contrôle de l'origine des requêtes. */
  PUBLIC_ORIGIN: z.url().default('http://localhost:5173'),
  TRUST_PROXY: flag.default(false),
  ALLOW_SIGNUP: flag.default(false),
  TRIAL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  PAYMENT_PROVIDER: z.enum(['aucun', 'simulateur']).default('aucun'),
  PAYMENT_WEBHOOK_SECRET: z.string().min(32).optional(),
  /** Chiffre les secrets de double authentification. Absente : la fonction n'est pas proposée. */
  MFA_SECRET_KEY: z.string().min(32).optional(),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  WEB_DIST: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Une variable vide dans .env équivaut à une variable absente.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) throw new Error(`Configuration invalide :\n${z.prettifyError(parsed.error)}`);
  const c = parsed.data;
  if (c.NODE_ENV === 'production') {
    if (c.PAYMENT_PROVIDER === 'simulateur') throw new Error('PAYMENT_PROVIDER=simulateur est interdit en production.');
    if (!c.PUBLIC_ORIGIN.startsWith('https://')) throw new Error('PUBLIC_ORIGIN doit être en https en production.');
  }
  if (c.PAYMENT_PROVIDER !== 'aucun' && !c.PAYMENT_WEBHOOK_SECRET) {
    throw new Error('PAYMENT_WEBHOOK_SECRET est obligatoire quand un prestataire de paiement est actif.');
  }
  const vapid = [c.VAPID_PUBLIC_KEY, c.VAPID_PRIVATE_KEY, c.VAPID_SUBJECT].filter(Boolean).length;
  if (vapid !== 0 && vapid !== 3) throw new Error('Les trois variables VAPID_* vont ensemble.');
  return c;
}
