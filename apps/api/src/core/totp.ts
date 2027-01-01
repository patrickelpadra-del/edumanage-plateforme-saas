import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { safeEqual } from './security.js';

// Codes à usage unique (RFC 6238) : SHA-1, 6 chiffres, 30 secondes, les réglages que toutes les applications acceptent.
const STEP_SECONDS = 30;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const newSecret = () => randomBytes(20);
export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP_SECONDS);

export function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

export function totp(secret: Buffer, step: number, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const at = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

/** Intervalle correspondant au code, à ± 30 secondes près, ou null. */
export function matchStep(secret: Buffer, code: string, now = Date.now()): number | null {
  const current = stepAt(now);
  return [current - 1, current, current + 1].find((s) => safeEqual(totp(secret, s), code)) ?? null;
}

export const otpauthUri = (secret: Buffer, account: string) =>
  `otpauth://totp/${encodeURIComponent(`EduManage:${account}`)}?${new URLSearchParams({ secret: base32(secret), issuer: 'EduManage', algorithm: 'SHA1', digits: '6', period: String(STEP_SECONDS) })}`;

// Codes de secours : sans caractères qui se confondent (0/O, 1/I/L), environ 49 bits.
const READABLE = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const newRecoveryCode = () => Array.from({ length: 10 }, () => READABLE[randomInt(READABLE.length)]).join('').replace(/^(.{5})/, '$1-');
export const cleanCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

// Chiffrement du secret. L'identifiant du compte est authentifié : un secret recopié sur un autre compte est rejeté.
const keyOf = (masterKey: string) => createHash('sha256').update(`edumanage-mfa|${masterKey}`).digest();

export function seal(masterKey: string, userId: string, secret: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(masterKey), iv).setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function unseal(masterKey: string, userId: string, sealed: string): Buffer {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Secret de double authentification illisible.');
  const decipher = createDecipheriv('aes-256-gcm', keyOf(masterKey), Buffer.from(iv, 'base64url'), { authTagLength: 16 }).setAAD(Buffer.from(userId)).setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]);
}
