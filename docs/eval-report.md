# Offline eval report: product matching

Deterministic golden set against the recorded public Consum catalog (`fixtures/catalog.json`). No API key, no LLM call. Regenerate with `npm run eval:report`.

| Metric | Result |
|---|---|
| Cases | 28 |
| Cold start: acceptable product | 27/28 |
| Cold start: exactly the bought product | 24/28 |
| Cold start: wrong and not flagged | 0 |
| With order history: exactly the bought product | 27/28 |
| LLM calls | 0 |
| CI gate | pass (cold accepted ≥ 75%, history exact ≥ 90%, silent wrong ≤ 2) |

| Case | List line | Should pick | Cold-start pick | Cold | With history |
|---|---|---|---|---|---|
| line-01 | leche semidesnatada | Leche Semidesnatada Brik 1 L | Leche Semidesnatada Brik 1 L | exact | exact |
| line-02 | leche sin lactosa semidesnatada | Leche sin Lactosa Semidesnatada Brik 1 L | Leche sin Lactosa Semidesnatada Brik 1 L | exact | exact |
| line-03 | bebida de avena | Bebida de Avena Brik 1 L | Bebida de Avena con Calcio Brik 1 L | acceptable | exact |
| line-04 | bebida de soja sin azucar | Bebida de Soja sin Azúcares Añadidos Brik 1 L | Bebida de Soja sin Azúcares Añadidos Brik 1 L | exact | exact |
| line-05 | yogur natural | Yogur Natural Pack de 4 Unidades 4 x 125 Gr | Yogur Natural Pack de 4 Unidades 4 x 125 Gr | exact | exact |
| line-06 | queso cottage | Cottage Natural 0% Materia Grasa 200 Gr | Queso Cottage 175 Gr | acceptable | acceptable |
| line-07 | requesón | Requesón Tarrina 250 Gr | Requesón Tarrina 250 Gr | exact | exact |
| line-08 | huevos | Huevo M 12UD 1 Dc | Huevo M 12UD 1 Dc | exact | exact |
| line-09 | pechuga de pollo | Pechuga Pollo Certificado Origen España | Pechuga Pollo Certificado Origen España | exact | exact |
| line-10 | carne picada vacuno | Preparado Picada de Vacuno 400 Gr | Preparado Picada de Vacuno 400 Gr | exact | exact |
| line-11 | salmón | 2 Lomos de Salmon 300 grs Aprox | 2 Lomos de Salmon 300 grs Aprox | exact | exact |
| line-12 | atún en aceite de oliva | Atún Claro Aceite Oliva Lata 72,5 Gr | Atún Claro Aceite Oliva Lata 72,5 Gr | exact | exact |
| line-13 | tofu | Tofu Bio 400 Gr | Tofu Bio 400 Gr | exact | exact |
| line-14 | garbanzos cocidos | Garbanzo Cocido Frasco 400 Gr | Garbanzo Cocido Frasco 400 Gr | exact | exact |
| line-15 | lentejas cocidas | Lenteja Pardina Cocida Frasco 400 Gr | Lenteja Pardina Cocida Frasco 400 Gr | exact | exact |
| line-16 | arroz largo | Arroz Largo 1 Kg | Arroz Largo 1 Kg | exact | exact |
| line-17 | tomate triturado | Tomate Triturado Lata 800 Gr | Tomate Triturado Lata 800 Gr | exact | exact |
| line-18 | copos de avena | Copos de Avena 500 Gr | Copos de Avena 500 Gr | exact | exact |
| line-19 | cebolla | Cebolla Seca Malla Tubo 1 Kg | Cebolla Seca Malla Tubo 1 Kg | exact | exact |
| line-20 | zanahoria | Zanahoria de Mesa Bolsa 1 Kg | Zanahoria de Mesa Bolsa 1 Kg | exact | exact |
| line-21 | espinacas frescas | Espinacas Bolsa 300 Gr | Espinacas Cortadas 400 Gr | wrong, flagged for review | exact |
| line-22 | plátano | Plátano Canario IGP | Plátano Canario IGP | exact | exact |
| line-23 | champiñones laminados | Champiñón Laminado Peso Variable | Champiñón Laminado Peso Variable | exact | exact |
| line-24 | mantequilla | Mantequilla Pastilla 250 Gr | Mantequilla Pastilla 250 Gr | exact | exact |
| line-25 | aceite de oliva virgen extra | Aceite Oliva Virgen Extra Botella 1 L | Aceite Oliva Virgen Extra Botella 1 L | exact | exact |
| line-26 | pan de molde sin gluten | Pan de Molde sin Gluten Clásico 350 Gr | Pan de Molde Cereales sin Gluten 300 Gr | acceptable | exact |
| line-27 | café molido | Café Molido Natural 250 Gr | Café Molido Natural 250 Gr | exact | exact |
| line-28 | pimiento rojo | Pimiento Rojo | Pimiento Rojo | exact | exact |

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
