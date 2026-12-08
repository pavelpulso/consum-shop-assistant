import type { BetaContentBlock, BetaMessage, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ModelClient } from './model.ts';

export const REPLAY_MODEL = 'replay';
export const REPLAY_LABEL = 'REPLAY MODE: hand-authored model responses from fixtures/replay, no model is called';

export interface ReplayToolCall { name: string; input: Record<string, unknown> }
export interface ReplayVariant { when?: string; text?: string; tools?: ReplayToolCall[] }
export interface ReplayScenario { id: string; description: string; match: string; steps: (ReplayVariant | ReplayVariant[])[] }
export interface ReplayFixture { scenarios: ReplayScenario[]; fallback: string }

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

const isToolResult = (b: { type: string }) => b.type === 'tool_result';

function textOfMessage(m: BetaMessageParam): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content as { type: string; text?: string }[]).filter(b => b.type === 'text').map(b => b.text).join('\n');
}

function isUserText(m: BetaMessageParam): boolean {
  return m.role === 'user' && (typeof m.content === 'string' || !(m.content as { type: string }[]).some(isToolResult));
}

function toolResultTexts(messages: BetaMessageParam[]): string[] {
  return messages.flatMap(m => (m.role === 'user' && Array.isArray(m.content) ? (m.content as { type: string; content?: unknown }[]).filter(isToolResult).map(b => String(b.content)) : []));
}

function findValue(results: string[], key: string): string | undefined {
  for (const text of [...results].reverse()) {
    try {
      const value = (JSON.parse(text) as Record<string, unknown>)[key];
      if (value !== undefined) return String(value);
    } catch {
      continue;
    }
  }
  return undefined;
}

function fill<T>(value: T, results: string[]): T {
  if (typeof value === 'string') return value.replace(PLACEHOLDER, (_, key: string) => findValue(results, key) ?? '?') as T;
  if (Array.isArray(value)) return value.map(v => fill(v, results)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, results)])) as T;
  return value;
}

function pickVariant(step: ReplayVariant | ReplayVariant[], lastResults: string): ReplayVariant | undefined {
  const variants = Array.isArray(step) ? step : [step];
  return variants.find(v => !v.when || new RegExp(v.when, 'i').test(lastResults));
}

export function planReplayStep(fixture: ReplayFixture, messages: BetaMessageParam[]): { text?: string; tools: ReplayToolCall[]; scenario?: string } {
  const lastUserIndex = messages.map(isUserText).lastIndexOf(true);
  const userText = lastUserIndex >= 0 ? textOfMessage(messages[lastUserIndex]) : '';
  const turn = messages.slice(lastUserIndex + 1);
  const results = toolResultTexts(messages);
  const scenario = fixture.scenarios.find(s => new RegExp(s.match, 'i').test(userText));
  if (!scenario) return { text: `${fixture.fallback}\n\nKnown replay prompts: ${fixture.scenarios.map(s => s.description).join(' | ')}`, tools: [] };
  const index = turn.filter(m => m.role === 'assistant').length;
  const lastResults = toolResultTexts(turn.slice(-1)).join('\n');
  const variant = scenario.steps[index] ? pickVariant(scenario.steps[index], lastResults) : undefined;
  if (!variant) return { text: fixture.fallback, tools: [], scenario: scenario.id };
  return { text: variant.text ? fill(variant.text, results) : undefined, tools: fill(variant.tools ?? [], results), scenario: scenario.id };
}

export function replayModel(fixture: ReplayFixture): ModelClient {
  return {
    model: REPLAY_MODEL,
    async create(params): Promise<BetaMessage> {
      const { text, tools } = planReplayStep(fixture, params.messages as BetaMessageParam[]);
      const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
      const content = [
        ...(text ? [{ type: 'text', text, citations: null }] : []),
        ...tools.map((t, i) => ({ type: 'tool_use', id: `toolu_replay_${suffix}_${i}`, name: t.name, input: t.input, caller: { type: 'direct' } })),
      ] as unknown as BetaContentBlock[];
      return {
        id: `msg_replay_${suffix}`, type: 'message', role: 'assistant', model: REPLAY_MODEL, content,
        stop_reason: tools.length ? 'tool_use' : 'end_turn', stop_sequence: null, stop_details: null, container: null, context_management: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      } as unknown as BetaMessage;
    },
  };
}

export async function loadReplayFixture(): Promise<ReplayFixture> {
  const { default: fixture } = await import('../../fixtures/replay/scenarios.json', { with: { type: 'json' } });
  return fixture as unknown as ReplayFixture;
}
