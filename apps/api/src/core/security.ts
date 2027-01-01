import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { badRequest } from './errors.js';

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const hmac = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export const hashPassword = (password: string) => hash(password, ARGON);

const decoy = hashPassword(newToken());
/** Même durée que le compte existe ou non. */
export async function checkPassword(stored: string | null | undefined, password: string): Promise<boolean> {
  const ok = await verify(stored ?? (await decoy), password).catch(() => false);
  return ok && Boolean(stored);
}

const OBVIOUS = ['motdepasse', 'password', 'azerty', 'qwerty', '123456', '000000', 'edumanage', 'kinshasa'];
export function assertStrongPassword(password: string, personal: Array<string | null | undefined>): void {
  const p = password.toLowerCase();
  const weak =
    OBVIOUS.some((w) => p.includes(w) && p.length - w.length < 6) ||
    new Set(p).size < 5 ||
    personal.some((v) => v && v.length >= 4 && p.includes(v.toLowerCase().replace(/^\+243/, '')));
  if (password.length < 10) throw badRequest('Le mot de passe doit contenir au moins 10 caractères.');
  if (weak) throw badRequest('Ce mot de passe est trop facile à deviner. Évitez votre nom, votre numéro et les suites simples.');
}

/** Normalise un numéro congolais (0812345678, 812345678, 00243…) au format +243812345678. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[\s().-]/g, '').replace(/^00/, '+');
  if (/^\+[0-9]{8,15}$/.test(digits)) return digits.startsWith('+243') && !/^\+243[1-9][0-9]{8}$/.test(digits) ? null : digits;
  const local = digits.replace(/^243(?=[0-9]{9}$)/, '').replace(/^0/, '');
  return /^[1-9][0-9]{8}$/.test(local) ? `+243${local}` : null;
}
