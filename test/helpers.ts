import type { BetaContentBlock, BetaMessage, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ModelClient } from '../src/agent/model.ts';

export type ScriptStep = (messages: BetaMessageParam[]) => { text?: string; tools?: { name: string; input: Record<string, unknown> }[] };

let counter = 0;

export function scriptedModel(steps: ScriptStep[]): ModelClient & { calls: number } {
  const model = {
    model: 'scripted',
    calls: 0,
    async create(params: { messages: BetaMessageParam[] }): Promise<BetaMessage> {
      const step = steps[model.calls++];
      if (!step) throw new Error('script exhausted');
      const { text, tools = [] } = step(params.messages);
      const content = [
        ...(text ? [{ type: 'text', text, citations: null }] : []),
        ...tools.map(t => ({ type: 'tool_use', id: `toolu_${++counter}`, name: t.name, input: t.input, caller: { type: 'direct' } })),
      ] as unknown as BetaContentBlock[];
      return {
        id: `msg_${counter}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content,
        stop_reason: tools.length ? 'tool_use' : 'end_turn', stop_sequence: null, stop_details: null, container: null, context_management: null,
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      } as unknown as BetaMessage;
    },
  };
  return model;
}

export function lastToolResults(messages: BetaMessageParam[]): string[] {
  const last = messages.at(-1);
  if (!last || !Array.isArray(last.content)) return [];
  return last.content.filter(b => b.type === 'tool_result').map(b => String((b as { content: unknown }).content));
}
