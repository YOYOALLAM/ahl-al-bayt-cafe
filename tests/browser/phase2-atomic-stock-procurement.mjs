import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const source = await readFile(resolve(root, 'pos.html'), 'utf8');
assert.match(source, /cafe_commit_stock_adjustment/);
assert.match(source, /cafe_commit_purchase_receipt/);
assert.match(source, /cafe_commit_supplier_payment/);
assert.match(source, /async function v15CommitOperations/);
assert.match(source, /paymentStatus:payment==='آجل'\?'unpaid':'paid'/);
assert.match(source, /productId,type:previous===0\?'رصيد افتتاحي':'وارد'/);
assert.match(source, /function addSupplier\(\)\{if\(!isOwner\(\)\)/);
assert.match(source, /function addPurchase\(\)\{\s*if\(!isOwner\(\)\)/);
assert.match(source, /function saveSupplierPayment69\(\)\{if\(!isOwner\(\)\)/);
assert.match(source, /CM-PUR-/);

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    const file = resolve(root, decodeURIComponent(pathname.slice(1) || 'pos.html'));
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); res.end('Forbidden'); return; }
    const bytes = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(bytes);
  } catch { res.writeHead(404); res.end('Not found'); }
});
await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen); });
const address = server.address();
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.stack || e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:' + address.port) return route.abort();
    return route.continue();
  });
  await page.goto('http://127.0.0.1:' + address.port + '/pos.html', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.ahlV15CommitOperations === 'function');

  const outcome = await page.evaluate(async () => {
    const calls = [];
    const row = (branch_code, entity, record_key, payload, revision = 1) => ({
      org_id: 'qa-org', branch_code, entity, record_key, payload, deleted: false,
      revision, updated_by: 'qa-user', updated_at: new Date().toISOString(),
    });
    cloudSession = { user: { id: 'qa-user' } };
    cloudClient = {
      rpc: async (name, args) => {
        calls.push({ name, args });
        if (name === 'cafe_transfer_finished_drink') {
          const id = args.p_transfer_id, productId = args.p_product_id;
          const source = row(args.p_source_branch, 'inventory', 'INV_KAFR_EL_ARAB_coffee', { id: 'INV_KAFR_EL_ARAB_coffee', productId, qty: 18, branch: 'كفر العرب', name: 'قهوة', unit: 'وحدة' }, 2);
          const target = row(args.p_target_branch, 'inventory', 'INV_EL_SHOROUK_2_coffee', { id: 'INV_EL_SHOROUK_2_coffee', productId, qty: 22, branch: 'الشروق 2', name: 'قهوة', unit: 'وحدة' }, 2);
          const out = row(args.p_source_branch, 'moves', 'TRF-' + id + '-OUT', { id: 'TRF-' + id + '-OUT', transferId: id, productId, type: 'تحويل صادر', qty: args.p_quantity }, 1);
          const incoming = row(args.p_target_branch, 'moves', 'TRF-' + id + '-IN', { id: 'TRF-' + id + '-IN', transferId: id, productId, type: 'تحويل وارد', qty: args.p_quantity }, 1);
          return { data: { success: true, sync_rows: [source, target, out, incoming] }, error: null };
        }
        const specs = name === 'cafe_commit_stock_adjustment'
          ? [args.p_stock, args.p_movement]
          : name === 'cafe_commit_purchase_receipt'
            ? [args.p_purchase, args.p_stock, args.p_movement, ...(args.p_cash_movement ? [args.p_cash_movement] : [])]
            : [args.p_purchase, args.p_payment, ...(args.p_cash_movement ? [args.p_cash_movement] : [])];
        const entities = name === 'cafe_commit_stock_adjustment'
          ? ['inventory', 'moves']
          : name === 'cafe_commit_purchase_receipt'
            ? ['purchases', 'inventory', 'moves', ...(args.p_cash_movement ? ['cashMovements'] : [])]
            : ['purchases', 'supplierPayments', ...(args.p_cash_movement ? ['cashMovements'] : [])];
        return { data: { success: true, sync_rows: specs.map((spec, i) => row(args.p_branch_code, entities[i], spec.record_key, spec.payload, 2)) }, error: null };
      },
    };
    const branch = 'KAFR_EL_ARAB';
    const stock = { id: 'INV_KAFR_EL_ARAB_coffee', productId: 'coffee', name: 'قهوة', qty: 22, min: 0, unit: 'وحدة', branch: 'كفر العرب' };
    const move = { id: 'MV-QA-1', productId: 'coffee', ingredient: 'قهوة', type: 'وارد', qty: 2, unit: 'وحدة', branch: 'كفر العرب', note: 'اختبار وارد' };
    const stockResult = await window.ahlV15CommitOperations([
      { ...row(branch, 'inventory', stock.id, stock), _baseRevision: 1 },
      { ...row(branch, 'moves', move.id, move), _baseRevision: 0 },
    ], new Map(), 'qa-org', {});

    const purchase = { id: 'PUR-QA-1', branch: 'كفر العرب', supplierId: 'SUP-QA', supplierName: 'مورد اختبار', productId: 'coffee', ingredientId: stock.id, item: 'قهوة', qty: 2, unit: 'وحدة', unitCost: 10, total: 20, payment: 'آجل', paymentStatus: 'unpaid', shiftId: null };
    const receiptMove = { ...move, id: 'MV-PUR-QA-1', type: 'استلام مشروب', note: 'المورد: مورد اختبار · تكلفة الوحدة 10' };
    const purchaseResult = await window.ahlV15CommitOperations([
      { ...row(branch, 'purchases', purchase.id, purchase), _baseRevision: 0 },
      { ...row(branch, 'inventory', stock.id, { ...stock, qty: 24 }), _baseRevision: 1 },
      { ...row(branch, 'moves', receiptMove.id, receiptMove), _baseRevision: 0 },
    ], new Map(), 'qa-org', {});

    const cashPurchase = { ...purchase, id: 'PUR-QA-CASH', payment: 'نقدي', paymentStatus: 'paid', shiftId: 'SHIFT-QA', total: 20, unitCost: 10, qty: 2 };
    const cashReceiptMove = { ...receiptMove, id: 'MV-PUR-QA-CASH', note: 'المورد: مورد اختبار · تكلفة الوحدة 10' };
    const purchaseCashMovement = { id: 'CM-PUR-PUR-QA-CASH', branch: 'كفر العرب', shiftId: 'SHIFT-QA', direction: 'out', amount: 20, type: 'supplier_purchase', note: 'شراء من المورد مورد اختبار' };
    const cashPurchaseResult = await window.ahlV15CommitOperations([
      { ...row(branch, 'purchases', cashPurchase.id, cashPurchase), _baseRevision: 0 },
      { ...row(branch, 'inventory', stock.id, { ...stock, qty: 26 }), _baseRevision: 1 },
      { ...row(branch, 'moves', cashReceiptMove.id, cashReceiptMove), _baseRevision: 0 },
      { ...row(branch, 'cashMovements', purchaseCashMovement.id, purchaseCashMovement), _baseRevision: 0 },
    ], new Map(), 'qa-org', {});

    const updatedPurchase = { ...purchase, paymentStatus: 'partial', lastPaymentAt: new Date().toISOString() };
    const payment = { id: 'SUPPAY-QA-1', purchaseId: purchase.id, supplierId: 'SUP-QA', supplierName: 'مورد اختبار', branch: 'كفر العرب', amount: 5, method: 'تحويل', reference: 'QA', shiftId: null };
    const paymentResult = await window.ahlV15CommitOperations([
      { ...row(branch, 'purchases', purchase.id, updatedPurchase, 2), _baseRevision: 2 },
      { ...row(branch, 'supplierPayments', payment.id, payment), _baseRevision: 0 },
    ], new Map(), 'qa-org', {});

    const transferId = 'TRF-QA-TRANSFER-01';
    const sourceBranch = 'KAFR_EL_ARAB', targetBranch = 'EL_SHOROUK_2';
    const sourceInventory = { ...stock, branch: 'كفر العرب', qty: 18 };
    const targetInventory = { ...stock, id: 'INV_EL_SHOROUK_2_coffee', branch: 'الشروق 2', qty: 22 };
    const transferOut = { id: 'TRF-' + transferId + '-OUT', transferId, transferDirection: 'out', productId: 'coffee', type: 'تحويل صادر', qty: 2, branch: 'كفر العرب' };
    const transferIn = { id: 'TRF-' + transferId + '-IN', transferId, transferDirection: 'in', productId: 'coffee', type: 'تحويل وارد', qty: 2, branch: 'الشروق 2' };
    const transferResult = await window.ahlV15CommitOperations([
      { ...row(sourceBranch, 'inventory', sourceInventory.id, sourceInventory, 1), _baseRevision: 1 },
      { ...row(targetBranch, 'inventory', targetInventory.id, targetInventory, 1), _baseRevision: 1 },
      { ...row(sourceBranch, 'moves', transferOut.id, transferOut), _baseRevision: 0 },
      { ...row(targetBranch, 'moves', transferIn.id, transferIn), _baseRevision: 0 },
    ], new Map(), 'qa-org', {});

    return {
      calls: calls.map(c => ({ name: c.name, args: c.args })),
      counts: [stockResult.uploaded, purchaseResult.uploaded, cashPurchaseResult.uploaded, paymentResult.uploaded, transferResult.uploaded],
      handled: [stockResult.handledKeys.size, purchaseResult.handledKeys.size, cashPurchaseResult.handledKeys.size, paymentResult.handledKeys.size, transferResult.handledKeys.size],
    };
  });

  console.log('DEBUG Phase2 atomic counts', outcome.counts, outcome.calls.map(c => ({ name: c.name, hasCash: !!c.args.p_cash_movement })));
  assert.deepEqual(outcome.calls.map(x => x.name), [
    'cafe_commit_stock_adjustment',
    'cafe_commit_purchase_receipt',
    'cafe_commit_purchase_receipt',
    'cafe_commit_supplier_payment',
    'cafe_transfer_finished_drink',
  ]);
  assert.equal(outcome.calls[0].args.p_movement.payload.productId, 'coffee');
  assert.equal(outcome.calls[1].args.p_purchase.payload.paymentStatus, 'unpaid');
  assert.equal(outcome.calls[1].args.p_stock.payload.qty, 24);
  assert.equal(outcome.calls[2].args.p_cash_movement.payload.type, 'supplier_purchase');
  assert.equal(outcome.calls[2].args.p_cash_movement.payload.amount, 20);
  assert.equal(outcome.calls[3].args.p_payment.payload.amount, 5);
  assert.equal(outcome.calls[3].args.p_cash_movement, null);
  const shiftExpected = await page.evaluate(() => {
    state.invoices = [];
    state.expenses = [];
    state.purchases = [
      { id: 'PUR-CASH-1', shiftId: 'SHIFT-QA', payment: 'نقدي', total: 20 },
      { id: 'PUR-LEGACY-1', shiftId: 'SHIFT-QA', payment: 'نقدي', total: 10 },
    ];
    state.cashMovements = [
      { id: 'CM-PUR-PUR-CASH-1', shiftId: 'SHIFT-QA', direction: 'out', amount: 20, type: 'supplier_purchase' },
    ];
    return shiftExpected({ id: 'SHIFT-QA', openingCash: 100 });
  });
  assert.equal(shiftExpected, 70, 'new purchase cash movements must not be deducted twice; legacy cash purchases remain included');
  assert.deepEqual(outcome.counts, [2, 3, 4, 2, 4]);
  assert.deepEqual(outcome.handled, [2, 3, 4, 2, 4]);
  assert.equal(outcome.calls[4].args.p_transfer_id, 'TRF-QA-TRANSFER-01');
  assert.equal(outcome.calls[4].args.p_source_branch, 'KAFR_EL_ARAB');
  assert.equal(outcome.calls[4].args.p_target_branch, 'EL_SHOROUK_2');
  assert.equal(outcome.calls[4].args.p_quantity, 2);
  assert.deepEqual(errors, []);
  console.log('PASS: manual stock changes use the atomic stock-adjustment RPC');
  console.log('PASS: supplier receipt commits purchase, inventory and movement as one bundle');
  console.log('PASS: cash supplier purchases also commit a cash-drawer outflow in the same bundle');
  console.log('PASS: shift reconciliation does not double-count cash supplier purchases');
  console.log('PASS: supplier payments update the purchase balance and payment ledger atomically');
  console.log('PASS: non-cash supplier payments do not create a cash-drawer movement');
  console.log('PASS: inter-branch transfers use the existing owner-only atomic transfer RPC');
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
