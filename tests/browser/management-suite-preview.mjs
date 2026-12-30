import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const posHtml = await readFile(resolve(root, 'pos.html'), 'utf8');
const match = posHtml.match(/<script id="v110-management-suite-integration">([\s\S]*?)<\/script>/);
assert.ok(match, 'POS integration bootstrap script must exist');
const integrationScript = match[1];

const fixtureState = {
  customers: [
    {
      id: 'CUS-LEGACY-1', name: 'PRIVATE_CUSTOMER_NAME', phone: '01012345678',
      marketingOptIn: true, marketingConsentAt: '2026-12-20T10:00:00.000Z',
      createdAt: '2026-12-20T10:00:00.000Z',
    },
    {
      id: 'CUS-VERIFIED-2', name: 'PRIVATE_VERIFIED_NAME', phone: '01098765432',
      marketingOptIn: true, createdAt: '2026-12-21T10:00:00.000Z',
      marketingConsentHistory: [{
        id: 'CONSENT-TEST-1', action: 'granted', at: '2026-12-21T10:00:00.000Z',
        source: 'in_person', actor: 'TEST_ACTOR',
      }],
    },
  ],
  invoices: [{
    id: 'INV-BROWSER-1', branch: 'كفر العرب', createdAt: '2026-12-30T10:00:00+02:00',
    items: [{ id: 'turkish', name: 'قهوة تركي', qty: 2, price: 50, line: 100 }],
    subtotal: 100, service: 5, tax: 5, discount: 0, total: 110,
    paidAmount: 110, payment: 'نقدي', paymentStatus: 'paid',
    customer: 'PRIVATE_INVOICE_CUSTOMER', phone: '01012345678',
  }],
  inventory: [{ id: 'STOCK-1', branch: 'الشروق 2', name: 'شاي', qty: 0, min: 4, unit: 'علبة' }],
  moves: [],
  payroll: [],
  employees: [],
  expenses: [],
  purchases: [],
  supplierPayments: [],
  loyaltyLedger: [],
  coupons: [],
};

const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Management Preview Browser Test</title></head>
<body style="margin:0;background:#101827;color:#fff;font-family:Arial,sans-serif">
<main id="management" class="page" style="display:block;max-width:1100px;margin:auto;padding:16px">
  <h2>لوحة الإدارة الحالية</h2>
  <p id="existing-panel">محتوى صفحة الإدارة الأصلية يبقى موجودًا.</p>
</main>
<script>
window.state = ${JSON.stringify(fixtureState)};
window.cloudMemberships = [];
window.__owner = true;
window.authIsManager = () => window.__owner === true;
window.showPage = (id) => { document.body.dataset.activePage = id; return id === 'management'; };
window.logoutUser = () => { window.__owner = false; };
</script>
<script>${integrationScript}</script>
<script>window.showPage('management');</script>
</body></html>`;

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/__management-suite-browser-test') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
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
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/__management-suite-browser-test`, { waitUntil: 'load' });
  await page.waitForSelector('#ahl-management-suite-preview .suite-card', { state: 'visible', timeout: 15000 });

  const pageText = await page.locator('#management').innerText();
  assert.match(pageText, /معاينة منظومة الإدارة 1\.1\.0/);
  assert.match(pageText, /قراءة فقط/);
  assert.match(pageText, /تحتاج إعادة تأكيد/);
  assert.match(pageText, /التوقع غير مفعّل/);
  assert.doesNotMatch(pageText, /PRIVATE_CUSTOMER_NAME|PRIVATE_VERIFIED_NAME|PRIVATE_INVOICE_CUSTOMER|01012345678|01098765432/);

  const invoiceCard = page.locator('#ahl-management-suite-preview .suite-card').filter({ hasText: 'فواتير صالحة للتحليل' });
  const invoiceValue = await invoiceCard.locator('strong').innerText();
  const asciiDigits = (value) => value.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
  assert.match(asciiDigits(invoiceValue), /1/, 'Arabic POS branch label must normalize so sales invoices are counted');

  const salesCard = page.locator('#ahl-management-suite-preview .suite-card').filter({ hasText: 'صافي المبيعات' });
  const salesValue = await salesCard.locator('strong').innerText();
  assert.match(asciiDigits(salesValue), /100/, 'POS invoice sales amount should appear in the analytics preview');

  const stateAfterInitialRender = await page.evaluate(() => JSON.stringify(window.state));
  assert.equal(stateAfterInitialRender, JSON.stringify(fixtureState), 'rendering the preview must not mutate POS state');

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(mobileOverflow, false, 'management preview should not cause horizontal overflow on a phone viewport');

  await page.evaluate(() => { window.__owner = false; return window.ahlManagementSuitePreviewRefresh(); });
  await page.waitForFunction(() => document.querySelector('#ahl-management-suite-preview')?.hidden === true);
  await page.evaluate(() => { window.__owner = true; window.showPage('management'); });
  await page.waitForFunction(() => document.querySelector('#ahl-management-suite-preview')?.hidden === false);

  assert.deepEqual(pageErrors, [], 'browser should not report uncaught JavaScript errors');

  const demoPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const demoErrors = [];
  const demoRequests = [];
  demoPage.on('request', (request) => demoRequests.push(request.url()));
  demoPage.on('pageerror', (error) => demoErrors.push(error.message));
  await demoPage.goto(`http://127.0.0.1:${address.port}/preview/management-suite-demo.html`, { waitUntil: 'load' });
  await demoPage.waitForSelector('#ahl-management-suite-preview .suite-card', { state: 'visible', timeout: 15000 });
  const demoText = await demoPage.locator('body').innerText();
  assert.match(demoText, /بيانات تجريبية فقط/);
  assert.match(demoText, /معاينة منظومة الإدارة 1\.1\.0/);
  assert.match(demoText, /٣٨٥ ج\\.م/);
  assert.doesNotMatch(demoText, /0100000000[1-3]|DEMO-CUSTOMER/);
  assert.equal(await demoPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
  assert.ok(demoRequests.every((url) => url.startsWith('http://127.0.0.1:')), 'standalone demo must not contact external services or production APIs');
  assert.deepEqual(demoErrors, [], 'standalone preview page should not report uncaught JavaScript errors');
  await demoPage.close();

  console.log('PASS: actual POS integration bootstrap loaded the preview module');
  console.log('PASS: Arabic branch label produced a valid invoice analytics count');
  console.log('PASS: customer names and phone numbers were not rendered');
  console.log('PASS: rendering did not mutate POS state');
  console.log('PASS: mobile viewport has no horizontal overflow');
  console.log('PASS: preview hides when manager permission is revoked and returns when restored');
  console.log('PASS: no uncaught browser JavaScript errors');
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
