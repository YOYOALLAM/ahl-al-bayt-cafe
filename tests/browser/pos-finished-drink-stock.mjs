import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const posSource = await readFile(resolve(root, 'pos.html'), 'utf8');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

assert.match(posSource, /cloudClient\.rpc\('cafe_commit_sale_bundle'/, 'new sales must use the atomic server commit');
assert.match(posSource, /async function v11CommitAtomicSales/, 'cloud sync must commit sale and stock as a single unit');
assert.doesNotMatch(posSource, /window\.requiredIngredients\s*=\s*\(\)\s*=>\s*\[\]\s*;/, 'the POS must not replace finished-drink deductions with an empty result');
assert.match(posSource, /stockDeductions/, 'the invoice must carry its finished-drink stock deductions');
assert.doesNotMatch(posSource, /خصم المبيعات من رصيد المشروب عند إصدار الفاتورة سيتم ربطه في المرحلة الثانية/, 'the inventory notice must not describe an implemented feature as pending');

const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    const file = resolve(root, decodeURIComponent(pathname.slice(1) || 'pos.html'));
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
  const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
  const pageErrors = [];
  const dialogs = [];
  page.on('pageerror', error => pageErrors.push(error.stack || error.message));
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    await dialog.accept();
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:' + address.port) {
      await route.abort();
      return;
    }
    await route.continue();
  });

  await page.goto('http://127.0.0.1:' + address.port + '/pos.html', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof completeSale === 'function' && typeof requiredIngredients === 'function', null, { timeout: 15000 });

  const stockNotice = await page.locator('#inventory .notice').innerText();
  assert.match(stockNotice, /يخصم التطبيق كمية كل مشروب تلقائيًا/);
  assert.match(stockNotice, /20 وحدة من كل مشروب في كل فرع/);
  assert.match(stockNotice, /الإضافات الستة لا تخصم/);

  await page.evaluate(() => {
    window.confirm = () => false;
    state = normalizeState(defaultState());
    state.menu = [
      { id: 'qa-drink', name: 'مشروب اختبار', price: 30, cat: 'مشروبات ساخنة', active: true },
      { id: 'qa-extra', name: 'إضافة اختبار', price: 5, cat: 'إضافات', active: true },
    ];
    state.inventory = [{
      id: 'INV_KA_qa-drink', productId: 'qa-drink', name: 'مشروب اختبار',
      qty: 20, min: 0, unit: 'وحدة', branch: 'كفر العرب',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }];
    state.invoices = [];
    state.moves = [];
    state.shifts = [];
    state.counter = 1;
    state.settings = { ...state.settings, service: 0, tax: 0, prefix: 'QA', deviceId: 'STOCKQA' };
    state.offers = [];
    state.deliveryZones = [];
    state.reservations = [];
    state.cafeTables = [];
    currentUser = { id: 'QA-OWNER', name: 'اختبار آلي', role: 'owner', branch: '*' };
    appliedCoupon = null;
    appliedOfferId = null;
    document.getElementById('branchSelect').value = 'كفر العرب';
    document.getElementById('paymentMethod').value = 'بطاقة';
    document.getElementById('orderType').value = 'تيك أواي';
    document.getElementById('customerName').value = 'عميل اختبار آلي';
    document.getElementById('customerPhone').value = '';
    document.getElementById('discountInput').value = '0';
    document.getElementById('orderNote').value = '';
    document.getElementById('deliveryFee').value = '0';
    cart = [
      { id: 'qa-drink', name: 'مشروب اختبار', price: 30, qty: 2 },
      { id: 'qa-extra', name: 'إضافة اختبار', price: 5, qty: 2 },
    ];
    window.__qaPreflight = {
      branch: branch(),
      cart: cart.map(row => ({ id: row.id, qty: row.qty })),
      menu: (state.menu || []).map(row => ({ id: row.id, cat: row.cat, name: row.name })),
      menuMatch: (state.menu || []).find(row => row.id === 'qa-drink') || null,
      stockRows: (state.inventory || []).map(row => ({ id: row.id, productId: row.productId, branch: row.branch, qty: row.qty })),
      requirements: requiredIngredients(cart).map(row => ({
        product: row.product, qty: row.qty, stockId: row.ingredient?.id || '',
        stockBranch: row.ingredient?.branch || '', invalid: !!row.invalid,
      })),
    };
    completeSale();
  });

  const afterSale = await page.evaluate(() => ({
    invoices: state.invoices.length,
    stockQty: state.inventory.find(row => row.productId === 'qa-drink' && row.branch === 'كفر العرب')?.qty,
    deductions: state.invoices[0]?.stockDeductions || [],
    moves: state.moves.filter(row => row.type === 'خصم مشروب').map(row => ({ qty: row.qty, note: row.note })),
    localSavedQty: JSON.parse(localStorage.getItem(KEY) || '{}').inventory?.[0]?.qty,
    invoiceItems: state.invoices[0]?.items?.map(row => ({ id: row.id, qty: row.qty })),
    preflight: window.__qaPreflight,
  }));
  assert.equal(afterSale.invoices, 1, 'a valid POS sale should create exactly one local invoice');
  assert.equal(afterSale.stockQty, 18, 'two finished drinks should reduce the branch stock from 20 to 18: ' + JSON.stringify(afterSale));
  assert.equal(afterSale.localSavedQty, 18, 'the deducted stock must be persisted with the invoice');
  assert.equal(afterSale.deductions.length, 1, 'only the finished drink should be deducted');
  assert.equal(afterSale.deductions[0].ingredientId, 'INV_KA_qa-drink');
  assert.equal(afterSale.deductions[0].qty, 2);
  assert.equal(afterSale.moves.length, 1, 'one matching stock movement should be recorded');
  assert.equal(afterSale.moves[0].qty, 2);
  assert.match(afterSale.moves[0].note, /فاتورة QA-KA-STOCKQA-000001/);
  assert.deepEqual(afterSale.invoiceItems, [{ id: 'qa-drink', qty: 2 }, { id: 'qa-extra', qty: 2 }]);

  await page.evaluate(() => {
    state.invoices = [];
    state.moves = [];
    state.inventory[0].qty = 1;
    state.counter = 2;
    cart = [{ id: 'qa-drink', name: 'مشروب اختبار', price: 30, qty: 2 }];
    completeSale();
  });
  const afterInsufficientStock = await page.evaluate(() => ({
    invoices: state.invoices.length,
    stockQty: state.inventory[0]?.qty,
    moves: state.moves.length,
  }));
  assert.equal(afterInsufficientStock.invoices, 0, 'insufficient stock must block invoice creation');
  assert.equal(afterInsufficientStock.stockQty, 1, 'a rejected sale must not change stock');
  assert.equal(afterInsufficientStock.moves, 0, 'a rejected sale must not create a movement');
  assert.ok(dialogs.some(message => message.includes('نقص مخزون المشروبات')), 'the user should receive an explicit insufficient-stock warning');

  await page.evaluate(() => {
    document.getElementById('branchSelect').value = 'الشروق 2';
    state.invoices = [];
    state.moves = [];
    cart = [{ id: 'qa-drink', name: 'مشروب اختبار', price: 30, qty: 1 }];
    completeSale();
  });
  const afterWrongBranch = await page.evaluate(() => ({
    invoices: state.invoices.length,
    branch: state.inventory[0]?.branch,
    stockQty: state.inventory[0]?.qty,
  }));
  assert.equal(afterWrongBranch.invoices, 0, 'stock from another branch must not authorize a sale');
  assert.equal(afterWrongBranch.branch, 'كفر العرب');
  assert.equal(afterWrongBranch.stockQty, 1);

  assert.deepEqual(pageErrors, [], 'POS should not throw uncaught browser errors during inventory sales');
  console.log('PASS: POS identifies automatic finished-drink stock deduction accurately');
  console.log('PASS: sale deducts the exact drink quantity and records its invoice-linked movement');
  console.log('PASS: billable extras do not consume finished-drink inventory');
  console.log('PASS: stock deduction is persisted locally with the invoice');
  console.log('PASS: insufficient stock blocks the sale without changing the stock');
  console.log('PASS: stock in another branch cannot authorize a sale');
  console.log('PASS: POS atomic server sale-commit integration remains present');
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
