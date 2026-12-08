import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';

const PER_MTOK: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

const CACHE_WRITE_MULTIPLIER = 1.25;

export function costUsd(model: string, usage: Pick<BetaUsage, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'>): number {
  const price = PER_MTOK[model] ?? PER_MTOK['claude-opus-5-5'];
  const dollars = usage.input_tokens * price.input
    + usage.output_tokens * price.output
    + (usage.cache_read_input_tokens ?? 0) * price.cacheRead
    + (usage.cache_creation_input_tokens ?? 0) * price.input * CACHE_WRITE_MULTIPLIER;
  return dollars / 1_000_000;
}
