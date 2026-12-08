import { chmod, mkdir, access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { BASE } from './consum.ts';
import { cartLines, type Plan } from './plan.ts';
import { log } from './log.ts';

const STATE_FILE = process.env.CONSUM_STATE ?? '.auth/state.json';
const CART_API = /\/api\/rest\/V2\.0\/shopping\/cart(\/zone|\/products\/\d+)?\?/;
const FORBIDDEN = /order|purchase|checkout|payment|pago|pedido/i;
const headed = process.argv.includes('--headed');

export interface CartLine {
  id: number;
  code: string;
  name: string;
  quantity: number;
  total: number;
}

export interface Cart {
  lines: CartLine[];
  products: number;
  delivery: number;
  total: number;
}

interface RawCart {
  productsData: {
    products: { product: { id: number; code: string; productData: { description?: string; name: string } }; quantityData: { quantity: number }; prices: { finalPriceWithPromotions: number } }[];
    summary: { totals: { totalsWithTotalPromotions: { totalWithPromotions: number } } };
  };
  otherItems: { expenses: { deliveryCosts: number; preparationCosts: number } };
  summary: { totals: { totalOrderAmountToPay: number } };
}

function toCart(raw: RawCart): Cart {
  return {
    lines: raw.productsData.products.map(p => ({
      id: p.product.id,
      code: p.product.code,
      name: p.product.productData.description ?? p.product.productData.name,
      quantity: p.quantityData.quantity,
      total: p.prices.finalPriceWithPromotions,
    })),
    products: raw.productsData.summary.totals.totalsWithTotalPromotions.totalWithPromotions,
    delivery: +(raw.summary.totals.totalOrderAmountToPay - raw.productsData.summary.totals.totalsWithTotalPromotions.totalWithPromotions).toFixed(2),
    total: raw.summary.totals.totalOrderAmountToPay,
  };
}

async function guard(context: BrowserContext): Promise<void> {
  await context.route('**/*', route => {
    const req = route.request();
    if (req.method() !== 'GET' && /consum\.es/.test(req.url()) && FORBIDDEN.test(new URL(req.url()).pathname)) {
      log.error(`Blocked ${req.method()} ${req.url()} — purchase actions are not allowed`);
      return route.abort();
    }
    return route.continue();
  });
}

export async function openSession(): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
  try {
    await access(STATE_FILE);
  } catch {
    throw new Error(`No saved session at ${STATE_FILE}. Run "consum login" first.`);
  }
  const browser = await chromium.launch({ headless: !headed });
  const context = await browser.newContext({ storageState: STATE_FILE, locale: 'es-ES' });
  await guard(context);
  return { browser, context, page: await context.newPage() };
}

export async function isLoggedIn(page: Page): Promise<boolean> {
  const header = page.locator('button.header-button', { hasText: /Carrito|€/ }).first();
  await header.waitFor({ timeout: 15000 }).catch(() => undefined);
  if (!(await header.isVisible().catch(() => false))) return false;
  const loginButton = page.locator('button.header-button', { hasText: /^\s*Inicia sesión\s*$/ });
  if (await loginButton.isVisible().catch(() => false)) return false;
  return (await page.context().cookies('https://iam.consum.es')).length > 0;
}

export async function loadWithCart(page: Page, url: string): Promise<Cart | undefined> {
  let cart: Cart | undefined;
  const onResponse = async (res: import('playwright').Response) => {
    if (!CART_API.test(res.url()) || !res.ok()) return;
    const body = await res.json().catch(() => undefined);
    if (body?.productsData) cart = toCart(body as RawCart);
  };
  page.on('response', onResponse);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForResponse(r => CART_API.test(r.url()), { timeout: 20000 }).catch(() => undefined);
  await page.waitForTimeout(1000);
  page.off('response', onResponse);
  await page.locator('#onetrust-reject-all-handler').click({ timeout: 3000 }).catch(() => undefined);
  return cart;
}

export async function login(opts: { remotePort?: number; cdp?: string } = {}): Promise<void> {
  if (!opts.remotePort && !opts.cdp && !process.env.DISPLAY && process.platform === 'linux') {
    throw new Error('No display. Use "consum login --remote" or "--cdp <url>", or run login on a machine with a screen and copy .auth/state.json here.');
  }
  await mkdir(dirname(STATE_FILE), { recursive: true });
  const browser = opts.cdp
    ? await chromium.connectOverCDP(opts.cdp)
    : await chromium.launch({
      headless: !process.env.DISPLAY,
      args: opts.remotePort ? [`--remote-debugging-port=${opts.remotePort}`, '--remote-debugging-address=127.0.0.1'] : [],
    });
  const context = opts.cdp ? browser.contexts()[0] : await browser.newContext({ locale: 'es-ES', viewport: { width: 1280, height: 800 } });
  await guard(context);
  const page = context.pages().find(p => !p.url().startsWith('chrome')) ?? (await context.newPage());
  await page.goto(`${BASE}/es`, { waitUntil: 'domcontentloaded' });
  await page.bringToFront().catch(() => undefined);
  if (opts.remotePort) {
    log.info(`Remote login: on your laptop run  ssh -N -L ${opts.remotePort}:127.0.0.1:${opts.remotePort} <this-server>`);
    log.info(`then open chrome://inspect in Chrome → Configure… → add localhost:${opts.remotePort} → click "inspect" under tienda.consum.es and log in there.`);
  } else {
    log.info('Log in to Consum in the opened browser window (email + password, you type them).');
  }
  const minutes = opts.remotePort || opts.cdp ? 20 : 5;
  log.info(`Waiting up to ${minutes} minutes...`);
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    if (page.isClosed()) throw new Error('Browser closed before login finished');
    if (/tienda\.consum\.es/.test(page.url()) && (await isLoggedIn(page))) {
      await context.storageState({ path: STATE_FILE });
      await chmod(STATE_FILE, 0o600);
      log.info(`Logged in. Session saved to ${STATE_FILE} (keep it private, it is gitignored).`);
      await browser.close();
      return;
    }
    await page.waitForTimeout(2000).catch(() => undefined);
  }
  await browser.close();
  throw new Error('Login timed out');
}

export async function readCart(): Promise<Cart> {
  const { browser, page } = await openSession();
  try {
    const cart = await loadWithCart(page, `${BASE}/es`);
    if (!(await isLoggedIn(page))) throw new Error('Session expired. Run "consum login" again.');
    if (!cart) throw new Error('Cart response not captured — site may have changed');
    return cart;
  } finally {
    await browser.close();
  }
}

export function formatCart(cart: Cart): string {
  return [
    '| Code | Product | Qty | Total |',
    '|---|---|---|---|',
    ...cart.lines.map(l => `| ${l.code} | ${l.name} | ${l.quantity} | ${l.total.toFixed(2)} € |`),
    '',
    `Products: ${cart.products.toFixed(2)} € · Delivery: ${cart.delivery.toFixed(2)} € · Total: ${cart.total.toFixed(2)} €`,
  ].join('\n');
}

export async function setQuantity(page: Page, id: number, target: number): Promise<number> {
  const box = page.locator('cmp-product-price-and-quantity').first();
  await box.waitFor({ timeout: 20000 });
  const input = box.locator(`#essential-unitselector--input-quantity-${id}`);
  const cartUpdate = () => page.waitForResponse(
    async r => CART_API.test(r.url()) && r.ok() && (await r.json().catch(() => undefined))?.productsData !== undefined,
    { timeout: 15000 },
  );
  const quantityIn = async (res: import('playwright').Response) =>
    toCart((await res.json()) as RawCart).lines.find(l => l.id === id)?.quantity ?? 0;

  let quantity: number;
  if (await input.isVisible().catch(() => false)) {
    quantity = Number((await input.inputValue()).replace(',', '.')) || 0;
  } else {
    const added = cartUpdate();
    await box.getByRole('button', { name: 'Añadir', exact: true }).click();
    const zipPrompt = page.locator('#form-input-zip-field').or(page.getByLabel(/c[oó]digo postal/i)).first();
    const outcome = await Promise.race([added, zipPrompt.waitFor({ timeout: 15000 }).then(() => 'zip' as const)]);
    if (outcome === 'zip') throw new Error('Site asks for login/postal code — session is not logged in');
    quantity = await quantityIn(outcome);
    await input.waitFor({ timeout: 10000 });
  }
  for (let guardSteps = 0; quantity < target && guardSteps < 50; guardSteps++) {
    const updated = cartUpdate();
    await box.locator('button:has(cmp-icon[name="icon-plus"])').click();
    quantity = await quantityIn(await updated);
  }
  return quantity;
}

export async function fillCart(plan: Plan, opts: { apply: boolean }): Promise<void> {
  const picks = cartLines(plan.items).map(l => ({ ...l.option, units: l.quantity }));
  const { browser, page } = await openSession();
  try {
    const before = await loadWithCart(page, `${BASE}/es`);
    if (!(await isLoggedIn(page))) throw new Error('Session expired. Run "consum login" again.');
    if (!before) throw new Error('Cart response not captured — site may have changed');
    log.info(`Current cart: ${before.lines.length} lines, ${before.total.toFixed(2)} €`);

    for (const pick of picks) {
      const p = pick.product;
      const have = before.lines.find(l => l.id === p.id)?.quantity ?? 0;
      const label = `${p.description} (${p.code})`;
      if (p.soldByWeight) {
        log.warn(`SKIP ${label}: sold by weight — add ${pick.units} kg manually`);
        continue;
      }
      if (have >= pick.units) {
        log.info(`OK   ${label}: already ${have} in cart (planned ${pick.units})`);
        continue;
      }
      if (!opts.apply) {
        log.info(`PLAN ${label}: ${have} -> ${pick.units}`);
        continue;
      }
      try {
        await page.goto(p.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const now = await setQuantity(page, p.id, pick.units);
        log.info(`ADD  ${label}: ${have} -> ${now}`);
        if (now !== pick.units) log.warn(`${label}: quantity is ${now}, planned ${pick.units}`);
      } catch (e) {
        log.error(`FAIL ${label}: ${(e as Error).message.split('\n')[0]}`);
      }
    }

    if (!opts.apply) {
      log.info('Dry run: no cart changes made. Re-run with --apply to add items.');
      return;
    }
    const after = await loadWithCart(page, `${BASE}/es`);
    if (after) console.log(formatCart(after));
    log.info('Cart prepared. Review and check out yourself on tienda.consum.es — this tool never places orders.');
  } finally {
    await browser.close();
  }
}
