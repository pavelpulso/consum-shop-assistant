# consum-shop-assistant

CLI agent for **Consum Online (tienda.consum.es)**: searches products, compares unit prices and pack sizes, matches a shopping list, prices the basket with Consum's own cart engine and (optionally) fills your Consum cart for you to review.

**It never places orders, pays, or changes delivery details.** Checkout is always done by a human on the website. As defence in depth, the browser blocks any non-GET request to `order|purchase|checkout|payment|pedido` paths.

## How it works

| Part | Mechanism | Login |
|---|---|---|
| Search, prices, unit prices, offers, stock | Public JSON endpoint the website itself uses: `GET /api/rest/V1.0/catalog/product?q=` | no |
| Delivery zone (assortment differs by zone) | `GET /api/rest/V1.0/shipping/area?zipCode=` → `x-tol-zone` / `x-tol-shipping-zone` headers | no |
| Basket total incl. discounts and delivery | `POST /api/rest/V2.0/shopping/cart/zone`: a stateless price quote, the same call an anonymous visitor's browser makes. It doesn't touch your account | no |
| Delivery rules (threshold text) | Parsed live from `/site/es/faq`; currently 7 € under 60 €, 4 € from 60 € | no |
| Reading / filling *your* cart | Playwright, real website UI, saved session from a manual login | yes |

There is no documented public API. The endpoints above are undocumented and can change without notice.

## Install

```bash
npm install            # Node >= 20; Playwright's Chromium: npx playwright install chromium (skip if already cached)
npm test               # unit tests (offline)
npm run smoke          # live cart-UI smoke test in an anonymous throwaway session (no account)
npm run smoke -- out/plan-XXXX.json   # same, but fills a whole plan and reports timing
```

## Usage

```bash
# search (read-only)
npm run consum -- search "tomate triturado" --zip 08001
npm run consum -- search "leche sin lactosa" --json

# plan a basket → prints Markdown (or compact JSON with --json), writes out/plan-<ts>.json + .md
npm run consum -- plan examples/list.json --zip 08001
npm run consum -- plan examples/list-25.json --json

# lock a decision so it is deterministic next time
npm run consum -- pin "carne picada vacuno" 922823

# cart (needs login once, see below)
npm run consum -- cart                          # show current cart
npm run consum -- cart-fill out/plan-XXXX.json  # DRY RUN: shows what would be added
npm run consum -- cart-fill out/plan-XXXX.json --apply [--headed]
```

`CONSUM_ZIP=08001` can replace `--zip`. Add `--verbose` for debug logs.

### Shopping list format

```json
{
  "store": "consum",
  "budget": 65,
  "zip_code": "08001",
  "items": [
    { "query": "champiñones laminados", "quantity": 1, "preferred_size_g": 300, "exclude": ["lata"] },
    { "query": "leche protein sin lactosa", "quantity": 2, "preferred_size_ml": 1000, "prefer_brand": "pascual" }
  ]
}
```

- `query`: Spanish. The plural and a singularised variant are both searched (`champiñones laminados` alone misses the fresh tray).
- `quantity × preferred_size_*` is the amount needed. The tool buys the **cheapest combination of packs covering ≥90% of it**: 1×400 g → one 400 g can; 2×400 g → one 800 g can.
- `exclude`: drop products whose name/brand contains any of these words. `prefer_brand`: puts that brand first when present.
- Without `preferred_size_*`, `quantity` = number of packs.

### Matching rules (deterministic, no LLM)

1. **Head word**: the first content word of the query must be one of the first two words of the product name. "requesón" picks `Requesón Tarrina`, not `Tortellini Relleno Requesón`. If nothing matches that way, the query is shortened from the end and searched again.
2. **Relevance** = share of query words found in the name/brand (ignores accents, plurals and stopwords).
3. **Processed markers** (`empanado`, `relleno`, `chocolate`, `yogur`, `ahumado`, … configurable) push a product down unless the query contains that word.
4. **Comparable size**: a product whose size can't be compared with `preferred_size_*` (ml vs g) goes down.
5. **Majority price unit**: among candidates, an odd unit (e.g. `100 gr` among `docena`) goes down. This is what stops "huevos" from picking a Kinder egg.
6. Then: not >2× oversized → head-word position → **cheapest cost for the needed amount**.
7. Unavailable products are listed separately, never picked. Active offer prices are used, with their end date.
8. Pack size comes from the name (`400 Gr`, `3 x 105 Gr`, `1 L`), or from price ÷ price-per-kg for fresh produce.
9. Under the 60 € threshold, the report says how much is missing. It never adds filler.

An item lands in `review` only when the pick is genuinely doubtful: no exact word match, head-word mismatch, looks processed, size not comparable, pinned product gone, or nothing found. Everything else is final.

## Preferences and pins: `preferences.json`

Copy `preferences.example.json` to `preferences.json` (gitignored; `CONSUM_PREFS` overrides the path). It stays small and has two parts:

- `zip_code`, `budget`, `rules`: read by the code. `exclude` applies to every item (e.g. `sesamo`). Also `avoid_brands`, `prefer_brands`, `min_cover`, `max_oversize`, `processed_markers` and `pins`.
- `meal_planning`: **never read by the code**. It is context for an LLM when you ask it to plan meals or a list.

**Pins** turn a decided substitution into a deterministic rule:

```bash
npm run consum -- pin "espinacas frescas" 7054273
```

A pinned query is fetched by product code: one request, no matching, never in `review`. If the pinned product is out of stock, normal matching runs and the item is flagged.

### Learning from your past orders: `import-orders`

```bash
npm run consum -- import-orders     # needs login; read-only GETs of your order history
npm run consum -- plan out/history-list.json   # "my usual": every product you bought, typical quantity
```

- **pins**: each bought product's name pins to its code. Your own site search terms are pinned too when unambiguous (a single word only if it is the first word of the product name). Existing pins are never overwritten.
- **history** (`code → every name it was sold under`): in normal matching, a product you bought before wins ties. If a generic query matches a bought product's name, it is fetched by code even when Consum's search misses it or the product was renamed.
- **out/history-list.json**: a ready list of everything you have bought, with median quantities. Delete the lines you don't need and plan it.

Tested on 2 real orders (46 lines), with the list written in generic words as a person would write it:

| | Before import | After import |
|---|---|---|
| Same product as actually bought | 37/46 | 42/46 |
| `history-list.json` (repeat order) | n/a | 33/33 exact, 0 review |

The 4 left are synonyms that no lexical matcher gets: "plátano" vs `Banana`, "queso cottage" vs `Cottage Natural 0%`, and Consum's own typo `Contramulos` (flagged). One `pin` or an LLM pass fixes them for good.

## Where an LLM is (and isn't) used

| Step | Who | LLM tokens |
|---|---|---|
| Write the weekly list from goals in `meal_planning` | LLM (optional) | ~1–2k per week |
| Search, compare, price, quote, fill cart | this CLI | **0** |
| Resolve `review` items (usually 0–4 of 25) | LLM or you, once, then `pin` | ~0.3k per item, once |

Feed an LLM only the compact output: `plan --json` prints ~3–5 KB for 25 items (≈1–1.5k tokens). Alternatives and reasons are included **only** for review items. `search --json` is compact too. Full details stay in `out/plan-*.json` for debugging.

## Measured cost of a 25-item session (2026-10-17, zone 08001)

| Step | Time | HTTP requests | Output to an LLM | LLM calls |
|---|---|---|---|---|
| `plan --json`, first run (no pins) | 15 s | 39 | 4.0 KB ≈ 1.2k tokens, 3 items in review | 0 |
| `plan --json`, routine (3 review items pinned) | 13–14 s | 34 | 3.4 KB ≈ 1.0k tokens, 0 in review | 0 |
| Fill cart, 25 lines (anonymous session, `npm run smoke -- plan.json`) | 142 s (~5.7 s/line) | browser | none | 0 |

Token figures are estimates (≈3.3 characters per token for this JSON). No exact count was taken: no API key was available. Plan time is dominated by the deliberate 400 ms gap between requests. Cart time is page loads plus one cart round-trip per `+` click.

## Login (only for `cart` / `cart-fill`)

```bash
npm run consum -- login
```

This opens a visible Chromium window. You log in yourself; the password is never seen or stored by the tool. The session cookies are saved to `.auth/state.json` (chmod 600, gitignored). It expires when Consum's session does: re-run `login`.

**Headless server (no screen):** run `login` on a machine with a display (e.g. a laptop with this repo), then copy the session:

```bash
scp .auth/state.json server:~/www/consum-shop-assistant/.auth/state.json
```

`CONSUM_STATE=/path/state.json` overrides the location.

`cart-fill` only **increases** quantities to the planned amount. It never removes or reduces what is already in the cart. Sold-by-weight items (granel) are skipped with a note: add those by hand.

## Limitations and risks

- **Undocumented endpoints**: a site redesign can break search (JSON shape) or cart filling (UI selectors). `npm run smoke` detects cart-UI breakage within a minute.
- **Anti-bot**: the site sits behind Imperva/Incapsula. Plain requests worked during testing (2026-10-17). The client is deliberately slow (≥400 ms between requests, one retry) and does not try to evade blocking: if it gets blocked, it stops.
- **robots.txt** disallows `/api/` for crawlers. This is a personal shopping assistant making a handful of requests per run, not a crawler. Don't use it for bulk scraping.
- **Not verified with a real logged-in account**: login detection and cart filling on an authenticated session (the UI flow itself was verified in an anonymous session).
- Prices are those at run time. Offers/coupons tied to your account aren't reflected in the anonymous quote.
- Matching is lexical with heuristics: it can't tell fresh from canned mushrooms unless you use `exclude`, `prefer_brand` or a pin. On the 25-item test list it got 22/25 right and flagged the other 3, with no unflagged wrong picks, but that is one list, not a guarantee.
- Some products (e.g. Groc Català meat) exist only in the Catalan zone. Without `zip_code` they are invisible.

## MCP: is it worth it?

**Not now.** All four functions already work as a CLI with JSON output (`search --json`, `plan` → JSON file), so Claude Code can call them through Bash. MCP would add a server process, a schema to maintain and session handling, for marginal gain.

It becomes worth it (~1–2 h with `@modelcontextprotocol/sdk`, stdio) if you want this from Claude Desktop / ChatGPT without a shell. Minimal interface:

| Tool | Input | Output |
|---|---|---|
| `search_products` | `query`, `zip?` | products with price, unit price, size, stock, url |
| `plan_basket` | shopping-list JSON | plan JSON (picks, alternatives, Consum quote, uncertainties) |
| `read_cart` | none | cart lines and totals (needs saved session) |
| `add_to_cart` | `plan` or `[{code, quantity}]`, `dry_run=true` default | per-line result |

No `checkout` tool, by design.
