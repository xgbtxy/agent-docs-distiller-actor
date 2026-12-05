import { Actor } from 'apify';
import type { ChargeEventName, ChargeRecord } from './types.js';

export const PPE_PRICES_USD: Record<ChargeEventName, number> = {
  'actor-start': 0.002,
  'page-distilled': 0.005,
  'spec-discovered': 0.01,
};

export interface ChargeClient {
  charge: (options: { eventName: string; count?: number }) => Promise<unknown>;
}

export class ChargeTracker {
  private readonly records: ChargeRecord[] = [];
  private readonly client: ChargeClient;

  constructor(client?: ChargeClient) {
    this.client = client ?? {
      charge: async (options) => Actor.charge(options),
    };
  }

  /**
   * Safely invokes Apify Actor.charge with a local fallback when running
   * outside Apify Cloud (e.g., local dry-runs or unit tests).
   */
  async safeCharge(eventName: ChargeEventName, count = 1): Promise<ChargeRecord> {
    if (count <= 0) {
      throw new Error(`Charge count must be positive, received ${count}`);
    }

    const unitPriceUsd = PPE_PRICES_USD[eventName];
    const totalUsd = Number((unitPriceUsd * count).toFixed(6));
    let mode: 'apify' | 'local-fallback' = 'apify';

    try {
      await this.client.charge({ eventName, count });
    } catch {
      mode = 'local-fallback';
    }

    const record: ChargeRecord = {
      eventName,
      count,
      unitPriceUsd,
      totalUsd,
      mode,
    };
    this.records.push(record);
    return record;
  }

  getRecords(): ChargeRecord[] {
    return [...this.records];
  }

  getTotalChargedUsd(): number {
    const sum = this.records.reduce((acc, r) => acc + r.totalUsd, 0);
    return Number(sum.toFixed(6));
  }
}
