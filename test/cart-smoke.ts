import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright';
import { setQuantity, loadWithCart, formatCart } from '../src/cart.ts';
import { searchProducts } from '../src/consum.ts';
import type { Plan } from '../src/plan.ts';

const ZIP = process.env.CONSUM_ZIP ?? '08001';
const planPath = process.argv[2];

async function setZip(page: Page): Promise<void> {
  await page.locator('#form-input-zip-field').fill(ZIP);
  await page.locator('#shipping-address-panel--btn-keep-buying').click();
  await page.waitForTimeout(2000);
}

const targets = planPath
  ? (JSON.parse(await readFile(planPath, 'utf8')) as Plan).items.flatMap(r => (r.pick && !r.pick.product.soldByWeight ? [{ product: r.pick.product, units: r.pick.units }] : []))
  : [{ product: (await searchProducts('Leche Desnatada Sin Lactosa Proteína 1 L'))[0], units: 2 }];

const browser = await chromium.launch();
const started = Date.now();
try {
  const page = await browser.newPage({ locale: 'es-ES' });
  const [anchor] = await searchProducts('Tomate Triturado Lata 400 Gr');
  await page.goto(anchor.url, { waitUntil: 'domcontentloaded' });
  await page.locator('#onetrust-reject-all-handler').click({ timeout: 8000 }).catch(() => undefined);
  await page.locator('cmp-product-price-and-quantity').getByRole('button', { name: 'Añadir', exact: true }).click();
  await setZip(page);
  const failures: string[] = [];
  for (const { product, units } of targets) {
    const t = Date.now();
    try {
      await page.goto(product.url, { waitUntil: 'domcontentloaded' });
      const got = await setQuantity(page, product.id, units).catch(async e => {
        if (!/postal/.test((e as Error).message)) throw e;
        await setZip(page);
        return setQuantity(page, product.id, units);
      });
      if (got !== units) failures.push(`${product.code}: ${got}/${units}`);
      console.error(`${product.code} ${got}/${units} ${((Date.now() - t) / 1000).toFixed(1)}s`);
    } catch (e) {
      failures.push(`${product.code}: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  const cart = await loadWithCart(page, targets[0].product.url);
  assert.ok(cart, 'cart response captured');
  console.log(formatCart(cart));
  console.log(JSON.stringify({ items: targets.length, failures, seconds: +((Date.now() - started) / 1000).toFixed(1), llm_calls: 0 }));
  assert.deepEqual(failures, []);
  console.log('cart smoke test passed (anonymous throwaway session, no account touched)');
} finally {
  await browser.close();
}
