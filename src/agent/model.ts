import Anthropic from '@anthropic-ai/sdk';
import { createOpenRouterClient } from './openrouter.ts';
import type { BetaMessage, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/beta/messages/messages';

export const AGENT_MODEL = process.env.AGENT_MODEL ?? 'claude-opus-5-5';

export type LlmProvider = 'anthropic' | 'openrouter';

export const isOpenRouter = (provider?: string) => provider === 'openrouter';

export type LlmMode = 'live' | 'replay';

export const isReplayMode = (mode?: string) => mode === 'replay';

export interface ModelClient {
  readonly model: string;
  create(params: Omit<MessageCreateParamsNonStreaming, 'model'>): Promise<BetaMessage>;
}

export function anthropicModel(opts: { apiKey?: string; model?: string } = {}): ModelClient {
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  const model = opts.model ?? AGENT_MODEL;
  return {
    model,
    create: params => client.beta.messages.create({
      ...params,
      model,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    }),
  };
}

export function openRouterModel(opts: { apiKey?: string; model?: string } = {}): ModelClient {
  return createOpenRouterClient({ apiKey: opts.apiKey, model: opts.model });
}

export async function createModel(opts: { mode?: string; provider?: string; apiKey?: string; openRouterApiKey?: string; model?: string } = {}): Promise<ModelClient> {
  if (isReplayMode(opts.mode)) {
    const { loadReplayFixture, replayModel } = await import('./replay.ts');
    return replayModel(await loadReplayFixture());
  }
  if (isOpenRouter(opts.provider)) return openRouterModel({ apiKey: opts.openRouterApiKey, model: opts.model });
  return anthropicModel(opts);
}
