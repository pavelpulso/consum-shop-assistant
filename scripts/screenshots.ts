import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:8799';
const OUT = 'docs/screenshots';
const USER = `shots${Date.now().toString(36)}`;

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1.5 });

await page.goto(BASE);
await page.fill('#user', USER);
await page.dispatchEvent('#user', 'change');
const send = async (text: string) => {
  await page.fill('#text', text);
  await page.click('#send');
  await page.waitForFunction(() => !document.querySelector('.msg.system b')?.parentElement?.textContent?.includes('working…') && !(document.getElementById('send') as HTMLButtonElement).disabled);
};
await send('Soy intolerante a la lactosa. Hazme la compra de la semana para 2.');
await send('Haz el pedido.');
await page.waitForSelector('.confirm button.primary');
await page.screenshot({ path: `${OUT}/chat-confirmation.png` });
await page.click('.confirm button.primary');
await page.waitForFunction(() => document.body.textContent?.includes('No he pedido ni pagado'));
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/chat-handoff.png` });

await page.goto(`${BASE}/traces/${USER}`);
await page.screenshot({ path: `${OUT}/trace-viewer.png`, fullPage: true });

await page.goto(pathToFileURL(resolve('docs/eval-report.html')).href);
await page.screenshot({ path: `${OUT}/eval-report.png`, fullPage: true });
await browser.close();
