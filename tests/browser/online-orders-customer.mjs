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
  const actions = [];
  const requestLog = [];
  const consoleLog = [];
  let deliveryMode = false;
  let createPayload = null;
  page.on('request', request => requestLog.push({ url: request.url(), method: request.method() }));
  page.on('console', message => consoleLog.push(message.text()));
  page.on('pageerror', error => pageErrors.push(error.stack || error.message));
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (url === 'https://nmvirrokyfkazufimooy.supabase.co/functions/v1/cafe-web-orders') {
      const corsHeaders = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'apikey,content-type', 'access-control-allow-methods': 'POST,OPTIONS' };
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: corsHeaders });
        return;
      }
      const body = route.request().postDataJSON();
      actions.push(body?.action);
      if (body?.action === 'status') {
        const payload = deliveryMode
          ? { ok: true, enabled: true, service_rate: 5, tax_rate: 5, supported_order_types: ['pickup','delivery'], delivery_enabled: true, delivery_fee_tax_mode: 'excluded', delivery_zones: [{ id: 'ZONE-TEST-1', name: 'منطقة الاختبار', fee: 20, eta_minutes: 35, active: true }] }
          : { ok: true, enabled: false, service_rate: 5, tax_rate: 5, supported_order_types: ['pickup'], delivery_enabled: false, delivery_zones: [], reason: 'الطلبات الإلكترونية متوقفة مؤقتًا.' };
        await route.fulfill({ status: 200, contentType: 'application/json', headers: corsHeaders, body: JSON.stringify(payload) });
      } else if (body?.action === 'create') {
        createPayload = body;
        await route.fulfill({
          status: 201, contentType: 'application/json', headers: corsHeaders,
          body: JSON.stringify({ ok: true, order_no: 'WEB-KA-999999', branch_code: 'KAFR_EL_ARAB', status: 'pending', order_type: 'delivery', delivery_zone_id: 'ZONE-TEST-1', delivery_fee: 20, items: [{ id: 'tea', name: 'Tea', qty: 1, price: 20, line: 20 }], subtotal: 20, service_rate: 5, service_amount: 1, tax_rate: 5, tax_amount: 1, total: 42, created_at: new Date().toISOString(), tracking_token: 'tracking-token-for-browser-test-1234567890' }),
        });
      } else {
        await route.fulfill({ status: 400, contentType: 'application/json', headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'Unexpected action in browser test.' }) });
      }
      return;
    }
    const parsed = new URL(url);
    if (parsed.origin !== `http://127.0.0.1:${address.port}`) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${address.port}/index.html`, { waitUntil: 'load' });
  await page.locator('#customerOpenBtn').click();
  await page.waitForTimeout(1200);
  const diagnostic = await page.evaluate(() => ({ portalClass: document.querySelector('#customerPortal')?.className, status: document.querySelector('#c4OnlineStatus')?.textContent, button: document.querySelector('#c4OrderForm button[type=submit]')?.disabled }));
  assert.ok(diagnostic.portalClass?.includes('open'), JSON.stringify({ diagnostic, pageErrors, consoleLog, requestLog, actions }));
  await page.waitForFunction(() => document.querySelector('#c4OnlineStatus')?.textContent.includes('متوقفة مؤقتًا'), null, { timeout: 12000 }).catch(() => { throw new Error(JSON.stringify({ diagnostic, pageErrors, consoleLog, requestLog, actions })); });
  const submit = page.locator('#c4OrderForm button[type="submit"]');
  assert.equal(await submit.isDisabled(), true, 'checkout must remain disabled while the backend gate is off');
  assert.match(await page.locator('#c4OnlineStatus').innerText(), /متوقفة مؤقتًا/);
  assert.ok((await page.locator('#c4FinalPreview').innerText()).includes('ج.م'));
  assert.deepEqual(actions, ['status'], 'the disabled checkout must not create any remote order');
  const pwaReady = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 8000))]));
  assert.equal(pwaReady, true, 'the local offline app-shell service worker must install');
  assert.deepEqual(pageErrors, [], 'customer page must not throw browser JavaScript errors');
  console.log('PASS: customer portal opens on a mobile viewport');
  console.log('PASS: online order status comes from the server');
  console.log('PASS: disabled online ordering cannot submit a fake/local order');
  console.log('PASS: the checkout displays the server-backed price preview');

  deliveryMode = true;
  actions.length = 0;
  await page.reload({ waitUntil: 'load' });
  await page.locator('#customerOpenBtn').click();
  await page.waitForFunction(() => {
    const option = document.querySelector('#c4Type option[value="delivery"]');
    return Boolean(option && !option.disabled);
  }, null, { timeout: 12000 });
  await page.locator('#c4Type').selectOption('delivery');
  await page.waitForSelector('#c4DeliveryZone', { timeout: 12000 });
  await page.locator('[data-c4custom]').first().click();
  await page.locator('[data-c4add]').click();
  await page.locator('#c4DeliveryZone').selectOption('ZONE-TEST-1');
  await page.locator('#c4OrderForm input[name="name"]').fill('عميل اختبار');
  await page.locator('#c4OrderForm input[name="phone"]').fill('01012345678');
  await page.locator('#c4OrderForm input[name="address"]').fill('شارع الاختبار، عمارة 10، الشروق 2');
  await page.waitForFunction(() => {
    const button = document.querySelector('#c4OrderForm button[type="submit"]');
    return button && !button.disabled;
  }, null, { timeout: 12000 });
  await page.locator('#c4OrderForm button[type="submit"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('WEB-KA-999999'), null, { timeout: 12000 });
  assert.equal(createPayload?.order_type, 'delivery');
  assert.equal(createPayload?.delivery_zone_id, 'ZONE-TEST-1');
  assert.equal(createPayload?.delivery_address, 'شارع الاختبار، عمارة 10، الشروق 2');
  assert.equal(createPayload?.payment_method, 'cash_on_delivery');
  assert.equal(createPayload?.delivery_fee, undefined, 'delivery fee must be calculated by the server');
  assert.match(await page.locator('#c4Content').innerText(), /رسوم التوصيل/);
  assert.deepEqual(pageErrors, [], 'delivery checkout must not throw browser JavaScript errors');
  console.log('PASS: branch delivery zones unlock the delivery checkout');
  console.log('PASS: customer delivery submission sends only zone/address, not a client-controlled fee');
  console.log('PASS: delivery fee is shown in the server-confirmed tracking receipt');
  console.log('PASS: no uncaught customer-page JavaScript errors');
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
