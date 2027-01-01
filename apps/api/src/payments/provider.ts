import type { Config } from '../core/config.js';
import type { Currency } from '../modules/money.js';
import { Simulator } from './simulator.js';

export const OPERATORS = ['mpesa', 'airtel', 'orange', 'afrimoney'] as const;
export type Operator = (typeof OPERATORS)[number];

export interface ProviderStatus {
  state: 'pending' | 'succeeded' | 'failed' | 'unknown';
  /** Montant et devise réellement encaissés selon le prestataire : francs entiers (CDF) ou cents (USD). */
  amount?: number;
  currency?: string;
  reason?: string;
}

/**
 * Contrat à remplir pour brancher un prestataire réel (agrégateur ou opérateur).
 * Voir docs/MOBILE_MONEY.md. Aucun prestataire réel n'est branché à ce jour.
 */
export interface PaymentProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** Demande le débit. `amount` : francs entiers (CDF) ou cents (USD). `reference` est notre identifiant unique : le renvoyer ne doit jamais débiter deux fois. Lève une erreur si l'issue est incertaine. */
  initiate(input: { reference: string; amount: number; currency: Currency; phone: string; operator: Operator }): Promise<{ accepted: boolean; reason?: string }>;
  /** Interrogation serveur à serveur : seule source qui confirme un paiement. */
  fetchStatus(reference: string): Promise<ProviderStatus>;
  /** Vérifie la signature du callback et en extrait la référence, ou renvoie null. */
  readWebhook(headers: Record<string, string | string[] | undefined>, rawBody: string): { reference: string } | null;
}

export function createProvider(config: Config): PaymentProvider | null {
  switch (config.PAYMENT_PROVIDER) {
    case 'simulateur': return new Simulator(config.PAYMENT_WEBHOOK_SECRET!);
    case 'aucun': return null;
  }
}
