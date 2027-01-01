import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerManagerQuestion,
  buildAnalytics,
  buildOperationalActionPlan,
  buildSalesForecast,
  exportAnalyticsCsv,
  PHASE6_BRANCHES,
} from '../src/phase6-analytics.mjs';
import { buildPhase6ActionPlan, buildPhase6FromPosState, buildPhase6FromSyncRecords } from '../src/phase6-adapter.mjs';

const baseInvoices = [
  {
    id: 'I-1', branch: 'KAFR_EL_ARAB', createdAt: '2026-12-01T10:00:00+02:00',
    subtotal: 100, discount: 10, service: 5, tax: 5, total: 100, paid: true,
    payment: 'cash', orderType: 'takeaway', customer: 'حساب تجريبي', phone: '01000000000',
    items: [{ id: 'coffee', name: 'قهوة تركي', quantity: 2, price: 50 }],
  },
  {
    id: 'I-2', branch: 'EL_SHOROUK_2', createdAt: '2026-12-02T11:00:00+02:00',
    subtotal: 200, discount: 20, service: 10, tax: 10, total: 220, paymentStatus: 'unpaid',
    payment: 'card', orderType: 'dine-in',
    items: [{ id: 'tea', name: 'شاي', qty: 2, unitPrice: 100 }],
  },
  {
    id: 'I-3', branch: 'KAFR_EL_ARAB', createdAt: '2026-12-03T12:00:00+02:00',
    subtotal: 500, total: 500, voided: true,
  },
  {
    id: 'I-4', branch: 'KAFR_EL_ARAB', createdAt: '2026-12-03T12:00:00+02:00',
    subtotal: 500, total: 500, removed: true,
  },
];

function makeForecastInvoices(count = 30, start = '2026-10-01') {
  const rows = [];
  const startDate = new Date(`${start}T12:00:00Z`);
  for (let index = 0; index < count; index += 1) {
    const date = new Date(startDate.getTime() + index * 86400000);
    rows.push({
      id: `F-${index + 1}`, branch: 'KAFR_EL_ARAB',
      createdAt: date.toISOString(), subtotal: 100 + (index % 5) * 10,
      total: 110 + (index % 5) * 10, paid: true,
    });
  }
  return rows;
}

const inventory = [
  { id: 'a', branch: 'KAFR_EL_ARAB', name: 'قهوة', qty: 2, min: 5, unit: 'كجم' },
  { id: 'b', branch: 'EL_SHOROUK_2', name: 'شاي', qty: 0, min: 4, unit: 'علبة' },
  { id: 'c', branch: 'EL_SHOROUK_2', name: 'سكر', qty: 20, min: 4, unit: 'كجم' },
];

test('exports the two established branch codes', () => {
  assert.deepEqual(Object.values(PHASE6_BRANCHES), ['KAFR_EL_ARAB', 'EL_SHOROUK_2']);
});

test('calculates invoice count, net sales, fees, discounts and average ticket', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.equal(result.kpis.invoices, 2);
  assert.equal(result.kpis.netSales, 270);
  assert.equal(result.kpis.grossReceipts, 320);
  assert.equal(result.kpis.discounts, 30);
  assert.equal(result.kpis.averageTicket, 135);
});

test('excludes merged and split-parent invoices to prevent double counting', () => { const rows = [baseInvoices[0], { ...baseInvoices[0], id: 'MERGED', mergedInto: 'TARGET' }, { ...baseInvoices[0], id: 'SPLIT-PARENT', splitParent: true }, { ...baseInvoices[0], id: 'SPLIT-CHILD', splitFrom: 'PARENT' }, { ...baseInvoices[0], id: 'MERGED-CHILD', mergedFrom: 'OLD' }]; const result = buildAnalytics({ invoices: rows }); assert.equal(result.kpis.invoices, 1); assert.equal(result.dataQuality.excludedInvoices, 4); });

test('excludes voided and removed invoices', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.equal(result.kpis.invoices, 2);
  assert.equal(result.dataQuality.excludedInvoices, 2);
});

test('distinguishes known collection from gross invoice value', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.equal(result.kpis.knownCollected, 100);
  assert.equal(result.kpis.knownPaidInvoices, 1);
  assert.equal(result.kpis.unpaidInvoices, 1);
  assert.equal(result.kpis.collectionCoveragePercent, 50);
});

test('does not treat legacy payment method as proof of payment', () => {
  const result = buildAnalytics({ invoices: [{ ...baseInvoices[0], paid: undefined, paymentStatus: undefined }] });
  assert.equal(result.kpis.knownPaidInvoices, 0);
  assert.equal(result.dataQuality.invoicesWithUnknownPaymentState, 1);
});

test('uses branch code to produce separate branch summaries', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.equal(result.branches.find((row) => row.branch === 'KAFR_EL_ARAB').netSales, 90);
  assert.equal(result.branches.find((row) => row.branch === 'EL_SHOROUK_2').netSales, 180);
});

test('branch filter only includes the selected branch', () => {
  const result = buildAnalytics({ invoices: baseInvoices }, { branch: 'EL_SHOROUK_2' });
  assert.equal(result.kpis.invoices, 1);
  assert.equal(result.kpis.netSales, 180);
});

test('date filters are inclusive in Cairo day keys', () => {
  const result = buildAnalytics({ invoices: baseInvoices }, { from: '2026-12-02', to: '2026-12-02' });
  assert.equal(result.kpis.invoices, 1);
  assert.equal(result.dailySales[0].date, '2026-12-02');
});

test('aggregates daily sales chronologically', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.deepEqual(result.dailySales.map((row) => row.date), ['2026-12-01', '2026-12-02']);
});

test('aggregates product quantity and line revenue', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.equal(result.topProducts[0].productName, 'قهوة تركي');
  assert.equal(result.topProducts[0].quantity, 2);
  assert.equal(result.topProducts[0].revenue, 100);
});

test('supports item qty and quantity variants', () => {
  const result = buildAnalytics({ invoices: [baseInvoices[1]] });
  assert.equal(result.topProducts[0].quantity, 2);
});

test('does not invent product revenue when line price is missing', () => {
  const result = buildAnalytics({ invoices: [{ ...baseInvoices[0], items: [{ name: 'منتج', qty: 3 }] }] });
  assert.equal(result.topProducts[0].quantity, 3);
  assert.equal(result.topProducts[0].revenue, null);
});

test('identifies low stock and critical stock', () => {
  const result = buildAnalytics({ inventory });
  assert.equal(result.inventory.lowStock.length, 2);
  assert.equal(result.inventory.lowStock[0].status, 'critical');
});

test('filters inventory by branch', () => {
  const result = buildAnalytics({ inventory }, { branch: 'KAFR_EL_ARAB' });
  assert.equal(result.inventory.totalTracked, 1);
});

test('counts movement anomalies without rewriting movements', () => {
  const result = buildAnalytics({ moves: [{ qty: -2 }, { qty: 4 }] });
  assert.equal(result.movements.count, 2);
  assert.equal(result.movements.negativeQuantityRows, 1);
});

test('sums payroll net amounts as payroll cost only', () => {
  const result = buildAnalytics({ payroll: [{ branch: 'KAFR_EL_ARAB', net: 2500 }, { branch: 'KAFR_EL_ARAB', net: 3000 }] });
  assert.equal(result.kpis.payrollNet, 5500);
});

test('does not infer gross profit when cost coverage is missing', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.equal(result.kpis.grossProfit, null);
  assert.equal(result.kpis.grossMarginPercent, null);
});

test('calculates gross profit only when every invoice has complete cost snapshots', () => {
  const result = buildAnalytics({
    invoices: baseInvoices.slice(0, 2),
    invoiceCostSnapshots: [
      { branch: 'KAFR_EL_ARAB', invoiceId: 'I-1', totalCost: 40, complete: true },
      { branch: 'EL_SHOROUK_2', invoiceId: 'I-2', totalCost: 80, complete: true },
    ],
  });
  assert.equal(result.dataQuality.costCoveragePercent, 100);
  assert.equal(result.kpis.costOfGoodsSold, 120);
  assert.equal(result.kpis.grossProfit, 150);
});

test('partial invoice cost coverage leaves gross profit unavailable', () => {
  const result = buildAnalytics({
    invoices: baseInvoices.slice(0, 2),
    invoiceCostSnapshots: [{ branch: 'KAFR_EL_ARAB', invoiceId: 'I-1', totalCost: 40, complete: true }],
  });
  assert.equal(result.dataQuality.costCoveragePercent, 50);
  assert.equal(result.kpis.grossProfit, null);
});

test('one incomplete cost line invalidates that invoice cost snapshot', () => {
  const result = buildAnalytics({
    invoices: [baseInvoices[0]],
    invoiceCostSnapshots: [
      { branch: 'KAFR_EL_ARAB', invoiceId: 'I-1', totalCost: 40, complete: true },
      { branch: 'KAFR_EL_ARAB', invoiceId: 'I-1', totalCost: 5, complete: false },
    ],
  });
  assert.equal(result.dataQuality.costCoveragePercent, 0);
  assert.equal(result.kpis.grossProfit, null);
});

test('forecast is disabled below minimum history threshold', () => {
  const result = buildSalesForecast(baseInvoices);
  assert.equal(result.eligible, false);
  assert.match(result.reason, /20/);
});

test('forecast is enabled with sufficient history', () => {
  const result = buildSalesForecast(makeForecastInvoices());
  assert.equal(result.eligible, true);
  assert.equal(result.days.length, 7);
  assert.equal(result.confidence, 'low');
});

test('forecast caps trend and does not produce negative daily sales', () => {
  const rows = makeForecastInvoices(35).map((row, index) => ({ ...row, subtotal: index < 28 ? 10 : 10000 }));
  const result = buildSalesForecast(rows);
  assert.equal(result.eligible, true);
  assert.ok(result.days.every((row) => row.expectedSales >= 0));
});

test('forecast threshold can be configured for controlled tests', () => {
  const rows = makeForecastInvoices(5);
  const result = buildSalesForecast(rows, { minimumInvoices: 5, minimumSpanDays: 5, daysAhead: 3 });
  assert.equal(result.eligible, true);
  assert.equal(result.days.length, 3);
});

test('insights warn when cost data is unavailable', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.ok(result.insights.some((row) => row.id === 'profitability-data-gap'));
});

test('insights warn when sales sample is too small for forecast', () => {
  const result = buildAnalytics({ invoices: baseInvoices });
  assert.ok(result.insights.some((row) => row.id === 'sales-history-thin'));
});

test('manager assistant responds to inventory question', () => {
  const analytics = buildAnalytics({ inventory });
  const answer = answerManagerQuestion('ما الأصناف التي تحتاج إعادة طلب؟', analytics);
  assert.equal(answer.intent, 'inventory');
  assert.equal(answer.evidence.length, 2);
});

test('manager assistant refuses to invent profit figures', () => {
  const analytics = buildAnalytics({ invoices: baseInvoices });
  const answer = answerManagerQuestion('كم الربح وهامش الربح؟', analytics);
  assert.equal(answer.intent, 'profitability');
  assert.match(answer.answer, /لا يمكن حساب الربح/);
});

test('manager assistant reports forecast limitation transparently', () => {
  const analytics = buildAnalytics({ invoices: baseInvoices });
  const answer = answerManagerQuestion('توقع مبيعات الأسبوع القادم', analytics);
  assert.equal(answer.intent, 'forecast');
  assert.match(answer.answer, /متوقف/);
});

test('manager assistant compares branches from selected data', () => {
  const analytics = buildAnalytics({ invoices: baseInvoices });
  const answer = answerManagerQuestion('قارن الفرعين', analytics);
  assert.equal(answer.intent, 'branches');
  assert.match(answer.answer, /كفر العرب/);
  assert.match(answer.answer, /الشروق 2/);
});

test('manager assistant summarizes sales with definitions', () => {
  const analytics = buildAnalytics({ invoices: baseInvoices });
  const answer = answerManagerQuestion('ملخص المبيعات', analytics);
  assert.equal(answer.intent, 'sales');
  assert.match(answer.answer, /قبل الخدمة والضريبة/);
});

test('manager assistant asks for a usable question when input is empty', () => {
  const analytics = buildAnalytics({});
  assert.equal(answerManagerQuestion('', analytics).intent, 'empty');
});

test('CSV export includes UTF-8 BOM', () => {
  const csv = exportAnalyticsCsv(buildAnalytics({ invoices: baseInvoices }));
  assert.ok(csv.startsWith('\uFEFF'));
});

test('CSV export escapes quotes', () => {
  const analytics = buildAnalytics({ invoices: [{ ...baseInvoices[0], items: [{ name: 'قهوة "مميزة"', qty: 1, price: 10 }] }] });
  const csv = exportAnalyticsCsv(analytics);
  assert.ok(csv.includes('قهوة ""مميزة""'));
});

test('CSV export neutralizes formula-like cells', () => {
  const analytics = buildAnalytics({ invoices: baseInvoices });
  analytics.branches[0].label = '=HYPERLINK("https://example.invalid")';
  const csv = exportAnalyticsCsv(analytics);
  assert.ok(csv.includes("'=HYPERLINK"));
});

test('sync adapter reads existing entity/payload envelope', () => {
  const result = buildAnalytics({ syncRecords: [
    { entity: 'invoices', branch_code: 'KAFR_EL_ARAB', deleted: false, payload: baseInvoices[0] },
    { entity: 'invoices', branch_code: 'EL_SHOROUK_2', deleted: false, payload: baseInvoices[1] },
  ] });
  assert.equal(result.kpis.invoices, 2);
});

test('sync adapter ignores deleted records', () => {
  const result = buildAnalytics({ syncRecords: [
    { entity: 'invoices', branch_code: 'KAFR_EL_ARAB', deleted: true, payload: baseInvoices[0] },
  ] });
  assert.equal(result.kpis.invoices, 0);
});

test('POS adapter consumes arrays without mutating source state', () => {
  const state = { invoices: baseInvoices.slice(0, 2), inventory, payroll: [{ net: 100 }] };
  const before = structuredClone(state);
  const result = buildPhase6FromPosState(state);
  assert.equal(result.kpis.invoices, 2);
  assert.deepEqual(state, before);
});

test('POS adapter tolerates absent optional arrays', () => {
  const result = buildPhase6FromPosState({ invoices: baseInvoices.slice(0, 1) });
  assert.equal(result.kpis.invoices, 1);
  assert.equal(result.dataQuality.inventoryRows, 0);
});

test('sync adapter drops customer and employee PII before analytics', () => {
  const rows = [
    { entity: 'invoices', branch_code: 'KAFR_EL_ARAB', payload: { ...baseInvoices[0], customer: 'اسم خاص', phone: '01012345678', deliveryAddress: 'عنوان خاص' } },
    { entity: 'employees', branch_code: 'KAFR_EL_ARAB', payload: { name: 'اسم موظف', phone: '01011111111', role: 'cashier', active: true } },
  ];
  const result = buildPhase6FromSyncRecords(rows);
  assert.equal(result.kpis.invoices, 1);
  assert.equal(JSON.stringify(result).includes('01012345678'), false);
  assert.equal(JSON.stringify(result).includes('عنوان خاص'), false);
  assert.equal(JSON.stringify(result).includes('اسم موظف'), false);
});

test('handles invalid date rows without crashing', () => {
  const result = buildAnalytics({ invoices: [{ id: 'bad', branch: 'KAFR_EL_ARAB', createdAt: 'not-a-date', subtotal: 50 }] });
  assert.equal(result.kpis.invoices, 0);
  assert.equal(result.dataQuality.invoicesWithoutDate, 1);
});

test('handles zero denominator without NaN or Infinity', () => {
  const result = buildAnalytics({});
  assert.equal(result.kpis.payrollToSalesPercent, null);
  assert.equal(result.kpis.collectionCoveragePercent, null);
  assert.ok(Number.isFinite(result.kpis.netSales));
});

test('does not mutate original invoice or inventory arrays', () => {
  const input = { invoices: structuredClone(baseInvoices), inventory: structuredClone(inventory) };
  const before = structuredClone(input);
  buildAnalytics(input);
  assert.deepEqual(input, before);
});

test('does not accept unknown branch names as valid branch data', () => {
  const result = buildAnalytics({ invoices: [{ ...baseInvoices[0], branch: 'UNKNOWN' }] });
  assert.equal(result.branches[0].invoices, 0);
  assert.equal(result.dataQuality.invoicesWithoutBranch, 1);
});

test('supports snake_case cost snapshot payloads from Supabase', () => {
  const result = buildAnalytics({
    invoices: [baseInvoices[0]],
    invoiceCostSnapshots: [{ branch_code: 'KAFR_EL_ARAB', invoice_id: 'I-1', total_cost: 40, complete: true }],
  });
  assert.equal(result.kpis.grossProfit, 50);
});

test('groups invoice totals by payment method and order type', () => {
  const result = buildAnalytics({ invoices: baseInvoices.slice(0, 2) });
  assert.equal(result.paymentMix.length, 2);
  assert.equal(result.orderTypes.length, 2);
  assert.ok(result.paymentMix.some((row) => row.label === 'cash'));
});

test('groups invoice totals by Cairo local hour', () => {
  const result = buildAnalytics({ invoices: baseInvoices.slice(0, 1) });
  assert.equal(result.hourlySales.length, 1);
  assert.equal(result.hourlySales[0].hour, 10);
});

test('groups inventory movement quantities by movement type', () => {
  const result = buildAnalytics({ moves: [{ type: 'in', qty: 3 }, { type: 'out', qty: -1 }] });
  assert.equal(result.movements.byType.length, 2);
});

test('manager assistant lists top moving products', () => {
  const analytics = buildAnalytics({ invoices: baseInvoices.slice(0, 1) });
  const answer = answerManagerQuestion('ما الأصناف الأكثر مبيعًا؟', analytics);
  assert.equal(answer.intent, 'products');
  assert.equal(answer.evidence[0].label, 'قهوة تركي');
});

test('forecast excludes voided and removed source invoices', () => {
  const rows = makeForecastInvoices(19);
  rows.push({ ...makeForecastInvoices(1)[0], id: 'VOID', createdAt: '2026-10-20T12:00:00Z', voided: true });
  const result = buildSalesForecast(rows);
  assert.equal(result.eligible, false);
  assert.equal(result.observed.invoices, 19);
});


test('branch filter scopes inventory movements consistently', () => {
  const result = buildAnalytics({ moves: [
    { branch: 'KAFR_EL_ARAB', type: 'in', qty: 4 },
    { branch: 'EL_SHOROUK_2', type: 'out', qty: -2 },
  ] }, { branch: 'KAFR_EL_ARAB' });
  assert.equal(result.movements.count, 1);
  assert.equal(result.movements.negativeQuantityRows, 0);
  assert.equal(result.movements.byType[0].type, 'in');
});

test('treats a sync invoice marked both voided and removed as non-sales', () => {
  const result = buildAnalytics({ invoices: [{
    id: 'LIVE-TEST-ROW', branch: 'KAFR_EL_ARAB', createdAt: '2026-12-13T13:33:44Z',
    subtotal: 100, total: 110, voided: true, removed: true,
  }] });
  assert.equal(result.kpis.invoices, 0);
  assert.equal(result.kpis.netSales, 0);
  assert.equal(result.dataQuality.excludedInvoices, 1);
});


test('normalizes Arabic POS branch labels for analytics without mutating live state', () => {
  const posState = {
    invoices: [
      {
        id: 'POS-AR-1', branch: 'كفر العرب', createdAt: '2026-12-30T10:00:00+02:00',
        subtotal: 100, total: 110, paidAmount: 110,
        items: [{ id: 'coffee', name: 'قهوة تركي', qty: 2, price: 50, line: 100 }],
      },
      {
        id: 'POS-AR-2', branch: 'الشروق 2', createdAt: '2026-12-30T11:00:00+02:00',
        subtotal: 80, total: 88, paidAmount: 88,
        items: [{ id: 'tea', name: 'شاي', qty: 2, price: 40, line: 80 }],
      },
    ],
    inventory: [
      { id: 'stock-a', branch: 'كفر العرب', name: 'قهوة', qty: 2, min: 5 },
      { id: 'stock-b', branch: 'الشروق 2', name: 'شاي', qty: 0, min: 4 },
    ],
    moves: [{ id: 'move-a', branch: 'كفر العرب', qty: -1 }],
    payroll: [{ id: 'pay-a', branch: 'الشروق 2', net: 250 }],
    employees: [],
  };
  const before = structuredClone(posState);
  const result = buildPhase6FromPosState(posState);

  assert.equal(result.kpis.invoices, 2);
  assert.equal(result.branches.find((row) => row.branch === 'KAFR_EL_ARAB').netSales, 100);
  assert.equal(result.branches.find((row) => row.branch === 'EL_SHOROUK_2').netSales, 80);
  assert.equal(result.inventory.totalTracked, 2);
  assert.equal(result.inventory.lowStock.length, 2);
  assert.equal(result.kpis.payrollNet, 250);
  assert.deepEqual(posState, before);
});

test('calculates known outstanding balances without guessing unknown payment states', () => {
  const partial = { ...baseInvoices[1], id: 'I-PARTIAL', paymentStatus: 'partially_paid', paidAmount: 100 };
  const result = buildAnalytics({ invoices: [...baseInvoices.slice(0, 2), partial] });
  assert.equal(result.kpis.knownOutstanding, 340);
  assert.equal(result.kpis.knownCollected, 200);
  assert.equal(result.kpis.unpaidInvoices, 1);
  assert.equal(result.kpis.partiallyPaidInvoices, 1);
  assert.equal(result.kpis.discountRatePercent, 10);
});

test('answers collection and peak-hour questions with traceable evidence', () => {
  const partial = { ...baseInvoices[1], id: 'I-PARTIAL', paymentStatus: 'partially_paid', paidAmount: 100 };
  const result = buildAnalytics({ invoices: [...baseInvoices.slice(0, 2), partial] });
  const collection = answerManagerQuestion('ما المبالغ المستحقة؟', result);
  const peaks = answerManagerQuestion('ما ساعات الذروة؟', result);
  assert.equal(collection.intent, 'collection');
  assert.match(collection.answer, /340/);
  assert.equal(peaks.intent, 'peak_hours');
  assert.equal(peaks.evidence[0].label, '11:00');
});

test('does not compare branches when the analytics query is scoped to one branch', () => {
  const result = buildAnalytics({ invoices: baseInvoices }, { branch: 'KAFR_EL_ARAB' });
  const answer = answerManagerQuestion('قارن الفرعين', result);
  assert.equal(answer.intent, 'branch_scope');
  assert.match(answer.answer, /مقيّد بفرع/);
});

test('builds a prioritized operational action plan from observed data only', () => {
  const partial = { ...baseInvoices[1], id: 'I-PARTIAL', paymentStatus: 'partially_paid', paidAmount: 100 };
  const result = buildAnalytics({ invoices: [...baseInvoices.slice(0, 2), partial], inventory });
  const plan = buildOperationalActionPlan(result);
  assert.ok(plan.actionCount >= 3);
  assert.ok(plan.highPriorityCount >= 2);
  assert.ok(plan.actions.some((row) => row.id === 'critical-stock'));
  assert.ok(plan.actions.some((row) => row.id === 'collection-follow-up'));
  assert.ok(plan.actions.some((row) => row.id === 'complete-cost-data'));
  const answer = answerManagerQuestion('ماذا أفعل اليوم؟', result);
  assert.equal(answer.intent, 'action_plan');
  assert.ok(Array.isArray(answer.actions));
});

test('POS adapter exposes the operational action plan and exports known outstanding balances', () => {
  const result = buildPhase6FromPosState({ invoices: baseInvoices.slice(0, 2), inventory });
  const plan = buildPhase6ActionPlan(result);
  const csv = exportAnalyticsCsv(result);
  assert.ok(plan.actionCount > 0);
  assert.equal(plan.branch, null);
  assert.match(csv, /المبالغ المعروفة غير المحصلة/);
  assert.match(csv, /220/);
});

test('deep operations analytics respects branch and date scope across finance and workforce records', () => {
  const operations = {
    expenses: [
      { id: 'E1', branch: 'KAFR_EL_ARAB', date: '2026-12-10T10:00:00Z', amount: 100, category: 'إيجار' },
      { id: 'E2', branch: 'EL_SHOROUK_2', date: '2026-12-10T10:00:00Z', amount: 999, category: 'كهرباء' },
    ],
    purchases: [
      { id: 'P1', branch: 'KAFR_EL_ARAB', date: '2026-12-11T10:00:00Z', total: 250, category: 'مواد خام' },
      { id: 'P2', branch: 'EL_SHOROUK_2', date: '2026-12-11T10:00:00Z', total: 888, category: 'مواد خام' },
    ],
    cashMovements: [
      { id: 'C1', branch: 'KAFR_EL_ARAB', date: '2026-12-11T10:00:00Z', direction: 'in', amount: 500 },
      { id: 'C2', branch: 'KAFR_EL_ARAB', date: '2026-12-11T11:00:00Z', direction: 'out', amount: 100 },
    ],
    reservations: [
      { id: 'R1', branch: 'KAFR_EL_ARAB', startAt: '2026-12-12T18:00:00Z', status: 'no_show' },
      { id: 'R2', branch: 'KAFR_EL_ARAB', startAt: '2026-12-12T19:00:00Z', status: 'confirmed' },
    ],
    attendance: [
      { id: 'A1', branch: 'KAFR_EL_ARAB', checkInAt: '2026-12-12T07:00:00Z', checkOutAt: '2026-12-12T15:00:00Z' },
    ],
    shifts: [
      { id: 'S1', branch: 'KAFR_EL_ARAB', openedAt: '2026-12-12T07:00:00Z', closedAt: '2026-12-12T15:00:00Z', status: 'closed', variance: -20 },
    ],
    maintenanceTickets: [
      { id: 'M1', branch: 'KAFR_EL_ARAB', openedAt: '2026-12-12T09:00:00Z', status: 'open', actualCost: 300, paidAmount: 100 },
    ],
  };
  const result = buildAnalytics(operations, { branch: 'KAFR_EL_ARAB', from: '2026-12-01', to: '2026-12-31' });
  assert.equal(result.kpis.operatingExpenses, 100);
  assert.equal(result.kpis.purchaseSpend, 250);
  assert.equal(result.kpis.cashIn, 500);
  assert.equal(result.kpis.cashOut, 100);
  assert.equal(result.kpis.cashNet, 400);
  assert.equal(result.kpis.reservations, 2);
  assert.equal(result.kpis.reservationNoShows, 1);
  assert.equal(result.kpis.attendanceHours, 8);
  assert.equal(result.kpis.cashVariance, 20);
  assert.equal(result.kpis.openMaintenanceTickets, 1);
  assert.equal(result.kpis.maintenanceOutstanding, 200);
  assert.equal(result.dataQuality.maintenanceCostRows, 1);
  assert.equal(result.dataQuality.invoicesWithoutBranch, null);
  assert.equal(result.dataQuality.operationRowsMissingBranch, null);
  assert.equal(answerManagerQuestion('ما المصروفات؟', result).intent, 'expenses');
  assert.equal(answerManagerQuestion('ما صافي حركة الخزنة؟', result).intent, 'cash_movements');
  assert.equal(answerManagerQuestion('ما حالة الحجوزات؟', result).intent, 'reservations');
  assert.equal(answerManagerQuestion('كم ساعات الحضور؟', result).intent, 'attendance');
  assert.equal(answerManagerQuestion('ما الصيانة المفتوحة؟', result).intent, 'maintenance');
  const plan = buildOperationalActionPlan(result);
  assert.ok(plan.actions.some((row) => row.id === 'cash-variance-review'));
  assert.ok(plan.actions.some((row) => row.id === 'maintenance-follow-up'));
  assert.ok(plan.actions.some((row) => row.id === 'reservation-no-show-review'));
});

test('sync-record adapter aggregates branch operations without returning customer or staff identifiers', () => {
  const rows = [
    { entity: 'reservations', branch_code: 'KAFR_EL_ARAB', deleted: false, payload: { status: 'no_show', date: '2026-12-12T10:00:00Z', customerName: 'Private Customer', phone: '01000000000' } },
    { entity: 'expenses', branch_code: 'KAFR_EL_ARAB', deleted: false, payload: { category: 'إيجار', date: '2026-12-12T10:00:00Z', amount: 200, description: 'Private note' } },
    { entity: 'attendance', branch_code: 'KAFR_EL_ARAB', deleted: false, payload: { checkInAt: '2026-12-12T07:00:00Z', checkOutAt: '2026-12-12T15:00:00Z', employeeName: 'Private Staff' } },
  ];
  const result = buildPhase6FromSyncRecords(rows, { branch: 'KAFR_EL_ARAB' });
  const serialized = JSON.stringify(result);
  assert.equal(result.kpis.reservationNoShows, 1);
  assert.equal(result.kpis.operatingExpenses, 200);
  assert.equal(result.kpis.attendanceHours, 8);
  assert.doesNotMatch(serialized, /Private Customer|01000000000|Private note|Private Staff/);
});

test('branch-manager advisor mode suppresses owner-only inventory and invoice cost data', () => {
  const state = {
    invoices: baseInvoices.slice(0, 1),
    inventoryCosts: [{ branch: 'KAFR_EL_ARAB', productId: 'P1', unitCost: 10 }],
    invoiceCostSnapshots: [{ branch: 'KAFR_EL_ARAB', invoiceId: 'I1', totalCost: 40, complete: true }],
  };
  const managerView = buildPhase6FromPosState(state, { branch: 'KAFR_EL_ARAB', includeCostData: false });
  assert.equal(managerView.kpis.grossProfit, null);
  assert.equal(managerView.dataQuality.inventoryCostRows, 0);
  assert.equal(managerView.dataQuality.invoiceCostSnapshotRows, 0);
});
