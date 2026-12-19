import type { ModelClient } from '../agent/model.ts';
import type { OpenRouterMessage } from '../agent/openrouter.ts';

export const DEFAULT_SPEND_CAP_USD = 2;

export class SpendCapError extends Error {
  constructor(readonly spent: number, readonly cap: number) {
    super(`Spend cap reached: $${spent.toFixed(4)} of $${cap.toFixed(2)}`);
  }
}

export class SpendTracker {
  spent = 0;
  constructor(readonly cap: number) {}
  get isExhausted() { return this.spent >= this.cap; }
  assertAvailable() { if (this.isExhausted) throw new SpendCapError(this.spent, this.cap); }
  add(cost: number) { this.spent += cost; }
}

export function withSpendCap(model: ModelClient, tracker: SpendTracker): ModelClient {
  return {
    model: model.model,
    async create(params) {
      tracker.assertAvailable();
      const res = await model.create(params);
      tracker.add((res as OpenRouterMessage).cost_usd ?? 0);
      return res;
    },
  };
}
