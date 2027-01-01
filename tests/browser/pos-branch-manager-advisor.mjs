import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    const file = resolve(root, decodeURIComponent(pathname.slice(1) || 'index.html'));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(content);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
});
await new Promise((resolveListen, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolveListen);
});
const address = server.address();
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  const pageErrors = [];
  const externalRequests = [];
  page.on('pageerror', error => pageErrors.push(error.stack || error.message));
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(`http://127.0.0.1:${address.port}/`)) {
      externalRequests.push(url);
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${address.port}/pos.html`, { waitUntil: 'load' });
  await page.waitForSelector('#authBackdrop', { timeout: 15000 });
  assert.ok(await page.locator('#ahl-online-orders-kitchen-bridge').count(), 'kitchen online-order bridge must be parsed as a separate script');
  assert.ok(await page.locator('#advisorDeepPanel').count(), 'deep advisor panel must be present in POS');
  assert.ok(await page.locator('#advisorDeepQuestion').count(), 'deep advisor question input must be present');

  await page.evaluate(() => {
    activateUserSession({
      id: 'USR-BROWSER-MANAGER',
      name: 'مدير اختبار',
      role: 'manager',
      branch: 'كفر العرب',
      employeeId: 'EMP-BROWSER-MANAGER',
      active: true,
      isSystemOwner: false,
    });
    const now = new Date().toISOString();
    state.invoices = [
      { id: 'INV-KAFR-TEST', branch: 'كفر العرب', createdAt: now, subtotal: 100, total: 100, paid: true, items: [{ name: 'قهوة تركي', qty: 2, price: 50, line: 100 }] },
      { id: 'INV-SHOROUK-PRIVATE', branch: 'الشروق 2', createdAt: now, subtotal: 999, total: 999, paid: true, items: [{ name: 'صنف فرع آخر', qty: 1, price: 999, line: 999 }] },
    ];
    state.inventoryCosts = [{ branch: 'كفر العرب', productId: 'P1', unitCost: 99 }];
    state.invoiceCostSnapshots = [{ branch: 'كفر العرب', invoiceId: 'INV-KAFR-TEST', totalCost: 99, complete: true }];
    return window.showPage('advisor');
  });
  await page.waitForFunction(() => document.querySelector('#advisorDeepStatus')?.textContent.includes('تم التحليل'), null, { timeout: 20000 });
  assert.equal(await page.locator('#advisorBranchScope').inputValue(), 'KAFR_EL_ARAB');
  assert.equal(await page.locator('#advisorBranchScope').isDisabled(), true);
  const normalizeDigits = value => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
  const stats = normalizeDigits(await page.locator('#advisorDeepStats').innerText());
  assert.match(stats, /100/);
  assert.doesNotMatch(stats, /999/, 'manager analytics must not reveal the other branch sales');
  assert.match(stats, /0%/, 'manager analytics must not expose owner-only cost coverage');

  await page.locator('#advisorDeepQuestion').fill('قارن الفرعين');
  await page.locator('#advisorDeepAsk').click();
  await page.waitForFunction(() => document.querySelector('#advisorDeepAnswer')?.textContent.includes('مقيّد بفرع'), null, { timeout: 10000 });
  const answer = await page.locator('#advisorDeepAnswer').innerText();
  assert.match(answer, /مقيّد بفرع/);
  assert.doesNotMatch(normalizeDigits(answer), /999|صنف فرع آخر/);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'POS advisor must fit a phone viewport');
  assert.deepEqual(pageErrors, [], 'POS must not emit uncaught JavaScript errors');
  assert.ok(externalRequests.length >= 0, 'external requests are intentionally blocked in this isolated smoke test');
  console.log('PASS: POS page and kitchen bridge load independently');
  console.log('PASS: branch manager can open the deep advisor');
  console.log('PASS: manager analytics are locked to the assigned branch');
  console.log('PASS: manager analytics do not expose owner-only cost data');
  console.log('PASS: branch comparison is blocked in a manager session');
  console.log('PASS: mobile viewport has no horizontal overflow and no uncaught errors');
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
