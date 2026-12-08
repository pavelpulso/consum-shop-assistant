## Model matrix: same golden set across models via OpenRouter

Run on 2026-12-08. 10 end-to-end cases from `evals/agent-cases.json`, identical for every model; judge `anthropic/claude-sonnet-5.5`, effort setting ignored (OpenRouter chat completions). Spend $0.6904 of the $2.00 cap (judge $0.3108).

| Model | Role | Cases | Quality (judge, 1-5) | Pass | Tool-call error rate | Malformed tool JSON | Failed runs | Cost | p50 latency |
|---|---|---|---|---|---|---|---|---|---|
| Nemotron 3 Ultra 550B (free) (`nvidia/nemotron-3-ultra-550b-a55b:free`) | free | 10/10 | 3.10 | 3/10 | 0.0% (0/33) | 0 | 0 | $0.0000 | 31.1 s |
| Gemma 4 31B (free) (`google/gemma-4-31b-it:free`) | free | 10/10 | 1.00 | 0/10 | 0.0% (0/1) | 0 | 10 | $0.0000 | 23.1 s |
| Flint v1.1 (free) (`recursive/flint-v1.1:free`) | free | 10/10 | 3.80 | 7/10 | 0.0% (0/81) | 0 | 0 | $0.0000 | 112.7 s |
| Claude Haiku 5.5 (`anthropic/claude-haiku-5.5`) | reference | 10/10 | 4.50 | 9/10 | 0.0% (0/42) | 0 | 0 | $0.0200 | 6.2 s |
| Claude Sonnet 5.5 (`anthropic/claude-sonnet-5.5`) | reference | 10/10 | 4.50 | 8/10 | 0.0% (0/50) | 0 | 0 | $0.3597 | 5.7 s |

Quality is the mean judge score over cases run. Pass needs every deterministic check and judge ≥ 4. Tool-call error rate is tool calls that returned an error (bad arguments, unknown code) over all tool calls. Free models report $0; their rate limits show as latency and retries.

- Gemma 4 31B (free): every run failed: upstream provider answered 429 "Provider returned error" through all 5 attempts (40 retries total), so 1.00 reflects the free tier being unavailable, not model quality. Re-probe confirmed the 429.
- Flint v1.1 (free): slow (p50 113 s) mostly from the 4 s request throttle plus long multi-call runs; 81 tool calls, none errored.
