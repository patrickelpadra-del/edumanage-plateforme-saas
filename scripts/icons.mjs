// Régénère les icônes PNG à partir de apps/web/public/icon.svg (nécessite Playwright).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = new URL('../apps/web/public/', import.meta.url);
const svg = `data:image/svg+xml;base64,${readFileSync(new URL('icon.svg', dir)).toString('base64')}`;
const browser = await chromium.launch();
for (const [name, size, pad] of [['icon-192', 192, 0], ['icon-512', 512, 0], ['icon-maskable', 512, 64]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<body style="margin:0;background:${pad ? '#2868d9' : 'transparent'}"><img src="${svg}" style="display:block;margin:${pad}px;width:${size - 2 * pad}px;height:${size - 2 * pad}px">`);
  await page.waitForFunction(() => document.images[0].complete);
  await page.screenshot({ path: new URL(`${name}.png`, dir).pathname, omitBackground: !pad });
  await page.close();
}
await browser.close();
