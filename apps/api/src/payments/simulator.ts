import { hmac, safeEqual } from '../core/security.js';
import type { PaymentProvider, ProviderStatus } from './provider.js';

const MAX_AGE_SECONDS = 300;

/**
 * Prestataire fictif pour le développement et les tests. Aucun argent ne circule.
 * Numéro terminé par 00 : refus du client. Terminé par 99 : jamais de réponse. Sinon : succès après quelques secondes.
 */
export class Simulator implements PaymentProvider {
  readonly name = 'simulateur';
  readonly simulated = true;
  delayMs = 4000;
  readonly transactions = new Map<string, { amount: number; currency: string; phone: string; at: number; override?: ProviderStatus }>();

  constructor(private readonly secret: string) {}

  async initiate(input: { reference: string; amount: number; currency: string; phone: string }): Promise<{ accepted: boolean }> {
    if (!this.transactions.has(input.reference)) this.transactions.set(input.reference, { amount: input.amount, currency: input.currency, phone: input.phone, at: Date.now() });
    return { accepted: true };
  }

  async fetchStatus(reference: string): Promise<ProviderStatus> {
    const t = this.transactions.get(reference);
    if (!t) return { state: 'unknown' };
    if (t.override) return t.override;
    if (t.phone.endsWith('99') || Date.now() - t.at < this.delayMs) return { state: 'pending' };
    if (t.phone.endsWith('00')) return { state: 'failed', reason: 'Refusé par le client (simulation)' };
    return { state: 'succeeded', amount: t.amount, currency: t.currency };
  }

  sign(rawBody: string, timestamp: number): Record<string, string> {
    return { 'x-timestamp': String(timestamp), 'x-signature': hmac(this.secret, `${timestamp}.${rawBody}`) };
  }

  readWebhook(headers: Record<string, string | string[] | undefined>, rawBody: string): { reference: string } | null {
    const timestamp = Number(headers['x-timestamp']);
    const signature = headers['x-signature'];
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > MAX_AGE_SECONDS || typeof signature !== 'string') return null;
    if (!safeEqual(signature, hmac(this.secret, `${timestamp}.${rawBody}`))) return null;
    try {
      const body: unknown = JSON.parse(rawBody);
      const reference = (body as { reference?: unknown }).reference;
      return typeof reference === 'string' ? { reference } : null;
    } catch {
      return null;
    }
  }
}
