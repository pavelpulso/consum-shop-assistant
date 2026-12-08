import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessage, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/beta/messages/messages';

export const AGENT_MODEL = process.env.AGENT_MODEL ?? 'claude-opus-5-5';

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

export async function createModel(opts: { mode?: string; apiKey?: string; model?: string } = {}): Promise<ModelClient> {
  if (isReplayMode(opts.mode)) {
    const { loadReplayFixture, replayModel } = await import('./replay.ts');
    return replayModel(await loadReplayFixture());
  }
  return anthropicModel(opts);
}
