import type { BetaContentBlock, BetaMessage, BetaMessageParam, BetaToolUnion, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/beta/messages/messages';

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const DEFAULT_OPENROUTER_MODEL = 'anthropic/claude-sonnet-5.5';

const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

type ChatToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface ChatResponse {
  id?: string;
  model?: string;
  choices?: { finish_reason?: string | null; message?: { content?: string | null; tool_calls?: ChatToolCall[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } };
  error?: { message?: string };
}

export type OpenRouterMessage = BetaMessage & { cost_usd?: number };

export interface OpenRouterStats {
  modelCalls: number;
  retries: number;
  toolCalls: number;
  malformedToolCalls: number;
}

export interface OpenRouterOptions {
  apiKey?: string;
  model?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  baseBackoffMs?: number;
  minIntervalMs?: number;
}

type CreateParams = Omit<MessageCreateParamsNonStreaming, 'model'>;
type Block = { type: string; [key: string]: unknown };

const sleepMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const textOfBlocks = (blocks: Block[]) => blocks.filter(b => b.type === 'text').map(b => String(b.text)).join('\n');

export function toChatMessages(system: CreateParams['system'], messages: BetaMessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const systemText = typeof system === 'string' ? system : textOfBlocks((system ?? []) as unknown as Block[]);
  if (systemText) out.push({ role: 'system', content: systemText });
  for (const m of messages) {
    const blocks: Block[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as Block[]);
    if (m.role === 'assistant') {
      const calls: ChatToolCall[] = blocks.filter(b => b.type === 'tool_use').map(b => ({
        id: String(b.id), type: 'function', function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) },
      }));
      out.push({ role: 'assistant', content: textOfBlocks(blocks) || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    for (const b of blocks.filter(x => x.type === 'tool_result')) {
      const content = typeof b.content === 'string' ? b.content : textOfBlocks((b.content ?? []) as Block[]);
      out.push({ role: 'tool', tool_call_id: String(b.tool_use_id), content: b.is_error ? `Error: ${content}` : content });
    }
    const text = textOfBlocks(blocks);
    if (text) out.push({ role: 'user', content: text });
  }
  return out;
}

export function toChatTools(tools: BetaToolUnion[] | undefined) {
  return (tools ?? []).map(t => {
    const tool = t as { name: string; description?: string; input_schema: unknown };
    return { type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.input_schema } };
  });
}

const STOP_REASONS: Record<string, BetaMessage['stop_reason']> = {
  stop: 'end_turn', tool_calls: 'tool_use', length: 'max_tokens', content_filter: 'refusal',
};

export class OpenRouterError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export function createOpenRouterClient(opts: OpenRouterOptions = {}) {
  const model = opts.model ?? DEFAULT_OPENROUTER_MODEL;
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? sleepMs;
  const maxAttempts = opts.maxAttempts ?? MAX_ATTEMPTS;
  const baseBackoff = opts.baseBackoffMs ?? BASE_BACKOFF_MS;
  const minInterval = opts.minIntervalMs ?? 0;
  const stats: OpenRouterStats = { modelCalls: 0, retries: 0, toolCalls: 0, malformedToolCalls: 0 };
  let lastRequestAt = 0;

  const post = async (body: unknown): Promise<ChatResponse> => {
    if (!opts.apiKey) throw new OpenRouterError('OPENROUTER_API_KEY is not set (LLM_PROVIDER=openrouter)');
    for (let attempt = 1; ; attempt++) {
      const wait = lastRequestAt + minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      const res = await doFetch(OPENROUTER_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => ({}))) as ChatResponse;
      const failed = !res.ok || (payload.error && !payload.choices);
      if (!failed) return payload;
      const status = res.ok ? 502 : res.status;
      if (RETRYABLE_STATUSES.has(status) && attempt < maxAttempts) {
        stats.retries++;
        const retryAfter = Number(res.headers.get('retry-after'));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : baseBackoff * 2 ** (attempt - 1);
        await sleep(Math.min(delay, MAX_BACKOFF_MS));
        continue;
      }
      throw new OpenRouterError(`OpenRouter ${status}: ${payload.error?.message ?? res.statusText}`, status);
    }
  };

  return {
    model,
    stats,
    async create(params: CreateParams): Promise<OpenRouterMessage> {
      const body = {
        model,
        max_tokens: params.max_tokens,
        messages: toChatMessages(params.system, params.messages as BetaMessageParam[]),
        tools: toChatTools(params.tools),
        usage: { include: true },
      };
      const started = stats.modelCalls++;
      const payload = await post(body);
      const choice = payload.choices?.[0];
      if (!choice?.message) throw new OpenRouterError(`OpenRouter returned no choices for ${model} (call ${started + 1})`);
      const content: BetaContentBlock[] = [];
      if (choice.message.content) content.push({ type: 'text', text: choice.message.content, citations: null } as unknown as BetaContentBlock);
      for (const call of choice.message.tool_calls ?? []) {
        stats.toolCalls++;
        let input: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON.parse(call.function.arguments || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('arguments are not an object');
          input = parsed as Record<string, unknown>;
        } catch {
          stats.malformedToolCalls++;
        }
        content.push({ type: 'tool_use', id: call.id, name: call.function.name, input, caller: { type: 'direct' } } as unknown as BetaContentBlock);
      }
      const usage = payload.usage ?? {};
      const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
      const hasToolUse = content.some(b => b.type === 'tool_use');
      return {
        id: payload.id ?? `or_${started}`,
        type: 'message',
        role: 'assistant',
        model,
        content,
        stop_reason: hasToolUse ? 'tool_use' : (STOP_REASONS[choice.finish_reason ?? 'stop'] ?? 'end_turn'),
        stop_sequence: null,
        usage: { input_tokens: Math.max((usage.prompt_tokens ?? 0) - cached, 0), output_tokens: usage.completion_tokens ?? 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 },
        cost_usd: usage.cost ?? 0,
      } as unknown as OpenRouterMessage;
    },
  };
}
