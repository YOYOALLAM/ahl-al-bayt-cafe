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
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: corsHeaders,
          body: JSON.stringify({ ok: true, enabled: false, service_rate: 5, tax_rate: 5, supported_order_types: ['pickup'], reason: 'الطلبات الإلكترونية متوقفة مؤقتًا.' }),
        });
      } else {
        await route.fulfill({
          status: 423,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'apikey,content-type', 'access-control-allow-methods': 'POST,OPTIONS' },
          body: JSON.stringify({ ok: false, error: 'الطلبات الإلكترونية متوقفة مؤقتًا.' }),
        });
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
  await page.waitForFunction(() => document.querySelector('#c4OnlineStatus')?.textContent.includes('متوقف مؤقتًا'), null, { timeout: 12000 }).catch(() => { throw new Error(JSON.stringify({ diagnostic, pageErrors, consoleLog, requestLog, actions })); });
  const submit = page.locator('#c4OrderForm button[type="submit"]');
  assert.equal(await submit.isDisabled(), true, 'checkout must remain disabled while the backend gate is off');
  assert.match(await page.locator('#c4OnlineStatus').innerText(), /متوقف مؤقتًا/);
  assert.ok((await page.locator('#c4FinalPreview').innerText()).includes('ج.م'));
  assert.deepEqual(actions, ['status'], 'the disabled checkout must not create any remote order');
  const pwaReady = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 8000))]));
  assert.equal(pwaReady, true, 'the local offline app-shell service worker must install');
  assert.deepEqual(pageErrors, [], 'customer page must not throw browser JavaScript errors');
  console.log('PASS: customer portal opens on a mobile viewport');
  console.log('PASS: online order status comes from the server');
  console.log('PASS: disabled online ordering cannot submit a fake/local order');
  console.log('PASS: the checkout displays the server-backed price preview');
  console.log('PASS: no uncaught customer-page JavaScript errors');
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
