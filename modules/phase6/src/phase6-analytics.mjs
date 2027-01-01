const BRANCHES = Object.freeze({
  KAFR_EL_ARAB: 'KAFR_EL_ARAB',
  EL_SHOROUK_2: 'EL_SHOROUK_2',
});

const BRANCH_LABELS = Object.freeze({
  KAFR_EL_ARAB: 'كفر العرب',
  EL_SHOROUK_2: 'الشروق 2',
});

const EXCLUDED_INVOICE_STATES = new Set(['void', 'voided', 'removed', 'cancelled', 'canceled', 'deleted']);
const UNPAID_STATES = new Set(['unpaid', 'pending', 'due', 'credit', 'partially_paid']);

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function firstNumber(...values) {
  for (const value of values) {
    const n = numberOrNull(value);
    if (n !== null) return n;
  }
  return null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function cairoDayKey(value) {
  const date = normalizeDate(value);
  if (!date) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function validBranch(value) {
  return Object.hasOwn(BRANCH_LABELS, value) ? value : null;
}

function extractSyncRows(input, entity) {
  return asArray(input?.syncRecords)
    .filter((row) => row && row.entity === entity && row.deleted !== true)
    .map((row) => ({ ...(row.payload || {}), branch: row.branch_code || row.payload?.branch }));
}

function rowsFor(input, key, entity) {
  if (Array.isArray(input?.[key])) return input[key];
  return extractSyncRows(input, entity);
}

function operationDate(row, fields) {
  for (const field of fields) {
    const date = normalizeDate(row?.[field]);
    if (date) return date;
  }
  return null;
}

function filterOperationalRows(rows, selectedBranch, from, to, dateFields) {
  return asArray(rows).filter((row) => {
    const branch = validBranch(row?.branch || row?.branchCode || row?.branch_code);
    if (selectedBranch && branch !== selectedBranch) return false;
    const day = operationDate(row, dateFields) ? cairoDayKey(operationDate(row, dateFields)) : null;
    if (from && (!day || day < from)) return false;
    if (to && (!day || day > to)) return false;
    return true;
  });
}

function sumAmounts(rows, fields) {
  return roundMoney(asArray(rows).reduce((sum, row) => sum + (firstNumber(...fields.map((field) => row?.[field])) ?? 0), 0));
}

function groupAmounts(rows, keyFields, amountFields) {
  const map = new Map();
  for (const row of asArray(rows)) {
    const key = String(keyFields.map((field) => row?.[field]).find((value) => value !== null && value !== undefined && value !== '') || 'غير محدد');
    const current = map.get(key) || { label: key, count: 0, amount: 0 };
    current.count += 1;
    current.amount += firstNumber(...amountFields.map((field) => row?.[field])) ?? 0;
    map.set(key, current);
  }
  return [...map.values()].map((row) => ({ ...row, amount: roundMoney(row.amount) })).sort((a, b) => b.amount - a.amount);
}

function isExcludedInvoice(invoice) {
  if (!invoice || invoice.voided === true || invoice.removed === true || invoice.deleted === true || invoice.mergedInto || invoice.splitParent || invoice.splitFrom || invoice.parentSplit || invoice.mergedFrom || invoice.refundStatus === 'confirmed_manual') return true;
  const status = String(invoice.status || invoice.state || '').toLowerCase();
  return EXCLUDED_INVOICE_STATES.has(status);
}

function invoiceDate(invoice) {
  return normalizeDate(invoice.createdAt || invoice.date || invoice.issuedAt || invoice.updatedAt);
}

function invoiceNetSales(invoice) {
  const subtotal = firstNumber(invoice.subtotal, invoice.subTotal, invoice.itemsSubtotal);
  const discount = firstNumber(invoice.discount, invoice.discountAmount) ?? 0;
  if (subtotal !== null) return Math.max(0, subtotal - discount);
  const total = firstNumber(invoice.total, invoice.grandTotal);
  return total === null ? null : Math.max(0, total - discount);
}

function invoiceGrandTotal(invoice) {
  return firstNumber(invoice.total, invoice.grandTotal, invoice.totalAmount);
}

function paidState(invoice) {
  if (invoice.paid === true || invoice.isPaid === true) return 'paid';
  if (invoice.paid === false || invoice.isPaid === false) return 'unpaid';
  const status = String(invoice.paymentStatus || invoice.collectionStatus || '').toLowerCase();
  if (['paid', 'settled', 'collected', 'completed'].includes(status)) return 'paid';
  if (UNPAID_STATES.has(status)) return status;
  const paidAmount = numberOrNull(invoice.paidAmount ?? invoice.amountPaid);
  if (paidAmount !== null) {
    const total = invoiceGrandTotal(invoice);
    if (total !== null && paidAmount >= total) return 'paid';
    if (paidAmount > 0) return 'partially_paid';
    return 'unpaid';
  }
  // Legacy POS `payment` is a payment method, not proof of collection.
  return 'unknown';
}

function collectItemLines(invoice) {
  return asArray(invoice.items).map((item) => {
    if (!item || typeof item !== 'object') return null;
    const quantity = firstNumber(item.quantity, item.qty, item.count) ?? 0;
    const unitPrice = firstNumber(item.unitPrice, item.price, item.sellingPrice);
    const lineRevenue = firstNumber(item.lineTotal, item.total, item.subtotal)
      ?? (unitPrice === null ? null : unitPrice * quantity);
    const productName = String(item.productName || item.name || item.title || 'منتج غير محدد').trim();
    if (!productName || quantity <= 0) return null;
    return { productId: String(item.productId || item.id || productName), productName, quantity, lineRevenue };
  }).filter(Boolean);
}

function safePercent(numerator, denominator) {
  return denominator > 0 ? Number(((numerator / denominator) * 100).toFixed(1)) : null;
}

function roundMoney(value) {
  return Number((Number(value || 0) + Number.EPSILON).toFixed(2));
}

/**
 * Builds a privacy-minimized analytics model from POS state or Supabase sync records.
 * It never mutates its input and deliberately drops names, phone numbers and addresses.
 */
export function buildAnalytics(input = {}, options = {}) {
  const allInvoices = rowsFor(input, 'invoices', 'invoices');
  const invoices = allInvoices.filter((row) => !isExcludedInvoice(row));
  const inventory = rowsFor(input, 'inventory', 'inventory');
  const moves = rowsFor(input, 'moves', 'moves');
  const payroll = rowsFor(input, 'payroll', 'payroll');
  const costRows = rowsFor(input, 'inventoryCosts', 'inventoryCosts');
  const costSnapshots = rowsFor(input, 'invoiceCostSnapshots', 'invoiceCostSnapshots');
  const webOrders = rowsFor(input, 'webOrders', 'webOrders');
  const employees = rowsFor(input, 'employees', 'employees');
  const expenses = rowsFor(input, 'expenses', 'expenses');
  const purchases = rowsFor(input, 'purchases', 'purchases');
  const cashMovements = rowsFor(input, 'cashMovements', 'cashMovements');
  const reservations = rowsFor(input, 'reservations', 'reservations');
  const attendance = rowsFor(input, 'attendance', 'attendance');
  const shifts = rowsFor(input, 'shifts', 'shifts');
  const maintenanceTickets = rowsFor(input, 'maintenanceTickets', 'maintenanceTickets');

  const from = options.from ? cairoDayKey(options.from) : null;
  const to = options.to ? cairoDayKey(options.to) : null;
  const selectedBranch = options.branch ? validBranch(options.branch) : null;
  const filteredMoves = moves.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode) === selectedBranch);
  const filteredCostRows = costRows.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode || row.branch_code) === selectedBranch);
  const filteredCostSnapshots = costSnapshots.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode || row.branch_code) === selectedBranch);
  const filteredWebOrders = webOrders.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode || row.branch_code) === selectedBranch);
  const filteredEmployees = employees.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode || row.branch_code) === selectedBranch);
  const filteredExpenses = filterOperationalRows(expenses, selectedBranch, from, to, ['date','createdAt','created_at','timestamp']);
  const filteredPurchases = filterOperationalRows(purchases, selectedBranch, from, to, ['date','createdAt','created_at','timestamp']);
  const filteredCashMovements = filterOperationalRows(cashMovements, selectedBranch, from, to, ['date','createdAt','created_at','at','timestamp']);
  const filteredReservations = filterOperationalRows(reservations, selectedBranch, from, to, ['startAt','start_at','date','createdAt','created_at']);
  const filteredAttendance = filterOperationalRows(attendance, selectedBranch, from, to, ['checkInAt','check_in_at','date','createdAt','created_at']);
  const filteredShifts = filterOperationalRows(shifts, selectedBranch, from, to, ['openedAt','startedAt','startAt','date','createdAt','created_at']);
  const filteredMaintenance = filterOperationalRows(maintenanceTickets, selectedBranch, from, to, ['openedAt','createdAt','created_at','date']);
  const allOperationalRowsInBranch = [
    ...filterOperationalRows(expenses,selectedBranch,null,null,['date','createdAt','created_at','timestamp']),
    ...filterOperationalRows(purchases,selectedBranch,null,null,['date','createdAt','created_at','timestamp']),
    ...filterOperationalRows(cashMovements,selectedBranch,null,null,['date','createdAt','created_at','at','timestamp']),
    ...filterOperationalRows(reservations,selectedBranch,null,null,['startAt','start_at','date','createdAt','created_at']),
    ...filterOperationalRows(attendance,selectedBranch,null,null,['checkInAt','check_in_at','date','createdAt','created_at']),
    ...filterOperationalRows(shifts,selectedBranch,null,null,['openedAt','startedAt','startAt','date','createdAt','created_at']),
    ...filterOperationalRows(maintenanceTickets,selectedBranch,null,null,['openedAt','createdAt','created_at','date']),
  ];
  const allOperationalRowsInPeriod = [
    ...filterOperationalRows(expenses,null,from,to,['date','createdAt','created_at','timestamp']),
    ...filterOperationalRows(purchases,null,from,to,['date','createdAt','created_at','timestamp']),
    ...filterOperationalRows(cashMovements,null,from,to,['date','createdAt','created_at','at','timestamp']),
    ...filterOperationalRows(reservations,null,from,to,['startAt','start_at','date','createdAt','created_at']),
    ...filterOperationalRows(attendance,null,from,to,['checkInAt','check_in_at','date','createdAt','created_at']),
    ...filterOperationalRows(shifts,null,from,to,['openedAt','startedAt','startAt','date','createdAt','created_at']),
    ...filterOperationalRows(maintenanceTickets,null,from,to,['openedAt','createdAt','created_at','date']),
  ];

  const normalizedInvoices = invoices.map((invoice) => {
    const date = invoiceDate(invoice);
    const branch = validBranch(invoice.branch || invoice.branchCode);
    const netSales = invoiceNetSales(invoice);
    const grandTotal = invoiceGrandTotal(invoice);
    const state = paidState(invoice);
    return {
      id: String(invoice.id || invoice.invoiceId || ''),
      date: date?.toISOString() || null,
      day: date ? cairoDayKey(date) : null,
      branch,
      netSales,
      grandTotal,
      discount: firstNumber(invoice.discount, invoice.discountAmount) ?? 0,
      service: firstNumber(invoice.service, invoice.serviceAmount) ?? 0,
      tax: firstNumber(invoice.tax, invoice.taxAmount) ?? 0,
      paymentState: state,
      paidAmount: firstNumber(invoice.paidAmount, invoice.amountPaid),
      paymentMethod: String(invoice.paymentMethod || invoice.payment || 'غير محدد'),
      orderType: String(invoice.orderType || invoice.order_type || 'غير محدد'),
      hour: date ? Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' }).format(date)) : null,
      items: collectItemLines(invoice),
    };
  }).filter((invoice) => {
    if (!invoice.day || invoice.netSales === null) return false;
    if (selectedBranch && invoice.branch !== selectedBranch) return false;
    if (from && invoice.day < from) return false;
    if (to && invoice.day > to) return false;
    return true;
  });

  const branchSummaries = Object.values(BRANCHES).map((branchCode) => {
    const branchInvoices = normalizedInvoices.filter((row) => row.branch === branchCode);
    return summarizeInvoices(branchInvoices, branchCode);
  });

  const netSales = roundMoney(normalizedInvoices.reduce((sum, row) => sum + row.netSales, 0));
  const grossReceipts = roundMoney(normalizedInvoices.reduce((sum, row) => sum + (row.grandTotal ?? 0), 0));
  const discounts = roundMoney(normalizedInvoices.reduce((sum, row) => sum + row.discount, 0));
  const knownPaidInvoices = normalizedInvoices.filter((row) => row.paymentState === 'paid');
  const unpaidInvoices = normalizedInvoices.filter((row) => row.paymentState === 'unpaid' || row.paymentState === 'pending' || row.paymentState === 'due');
  const partialInvoices = normalizedInvoices.filter((row) => row.paymentState === 'partially_paid');
  const paidAmountKnown = normalizedInvoices.reduce((sum, row) => {
    if (row.paidAmount !== null) return sum + row.paidAmount;
    if (row.paymentState === 'paid') return sum + (row.grandTotal ?? 0);
    return sum;
  }, 0);
  const knownOutstanding = normalizedInvoices.reduce((sum, row) => {
    if (['unpaid', 'pending', 'due'].includes(row.paymentState)) return sum + (row.grandTotal ?? 0);
    if (row.paymentState === 'partially_paid' && row.paidAmount !== null && row.grandTotal !== null) {
      return sum + Math.max(0, row.grandTotal - row.paidAmount);
    }
    return sum;
  }, 0);
  const discountRatePercent = netSales + discounts > 0 ? safePercent(discounts, netSales + discounts) : null;

  const dayMap = new Map();
  for (const invoice of normalizedInvoices) {
    const current = dayMap.get(invoice.day) || { date: invoice.day, invoices: 0, netSales: 0, discounts: 0 };
    current.invoices += 1;
    current.netSales += invoice.netSales;
    current.discounts += invoice.discount;
    dayMap.set(invoice.day, current);
  }
  const dailySales = [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)).map((row) => ({
    ...row, netSales: roundMoney(row.netSales), discounts: roundMoney(row.discounts),
  }));

  const productMap = new Map();
  for (const invoice of normalizedInvoices) {
    for (const item of invoice.items) {
      const current = productMap.get(item.productId) || { productId: item.productId, productName: item.productName, quantity: 0, revenue: 0, revenueKnown: true };
      current.quantity += item.quantity;
      if (item.lineRevenue === null) current.revenueKnown = false;
      else current.revenue += item.lineRevenue;
      productMap.set(item.productId, current);
    }
  }
  const topProducts = [...productMap.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 10).map((row) => ({
    ...row, revenue: row.revenueKnown ? roundMoney(row.revenue) : null,
  }));

  const aggregateGroup = (rows, keyName) => {
    const map = new Map();
    for (const row of rows) {
      const key = String(row[keyName] || 'غير محدد');
      const current = map.get(key) || { label: key, invoices: 0, netSales: 0, grossTotal: 0, knownCollected: 0 };
      current.invoices += 1;
      current.netSales += row.netSales;
      current.grossTotal += row.grandTotal ?? 0;
      if (row.paidAmount !== null) current.knownCollected += row.paidAmount;
      else if (row.paymentState === 'paid') current.knownCollected += row.grandTotal ?? 0;
      map.set(key, current);
    }
    return [...map.values()].map((row) => ({
      ...row, netSales: roundMoney(row.netSales), grossTotal: roundMoney(row.grossTotal), knownCollected: roundMoney(row.knownCollected),
    })).sort((a, b) => b.netSales - a.netSales);
  };
  const paymentMix = aggregateGroup(normalizedInvoices, 'paymentMethod');
  const orderTypes = aggregateGroup(normalizedInvoices, 'orderType');
  const hourMap = new Map();
  for (const invoice of normalizedInvoices) {
    if (invoice.hour === null) continue;
    const current = hourMap.get(invoice.hour) || { hour: invoice.hour, invoices: 0, netSales: 0 };
    current.invoices += 1;
    current.netSales += invoice.netSales;
    hourMap.set(invoice.hour, current);
  }
  const hourlySales = [...hourMap.values()].sort((a, b) => a.hour - b.hour).map((row) => ({ ...row, netSales: roundMoney(row.netSales) }));

  const stockRows = inventory.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode) === selectedBranch).map((row) => {
    const quantity = firstNumber(row.qty, row.quantity, row.stock) ?? 0;
    const minimum = firstNumber(row.min, row.minimum, row.minQty) ?? 0;
    return {
      branch: validBranch(row.branch || row.branchCode),
      productId: String(row.productId || row.id || row.name || ''),
      productName: String(row.name || row.productName || 'صنف غير مسمى'),
      quantity,
      minimum,
      status: minimum > 0 && quantity <= minimum ? (quantity <= minimum * 0.5 ? 'critical' : 'low') : 'ok',
      unit: String(row.unit || ''),
    };
  });
  const lowStock = stockRows.filter((row) => row.status !== 'ok').sort((a, b) => a.quantity - b.quantity);

  const payrollRows = payroll.filter((row) => !selectedBranch || validBranch(row.branch || row.branchCode) === selectedBranch);
  const payrollNet = roundMoney(payrollRows.reduce((sum, row) => sum + (firstNumber(row.net, row.total, row.paidAmount) ?? 0), 0));
  const costByInvoice = new Map();
  for (const row of filteredCostSnapshots) {
    const invoiceId = String(row.invoiceId || row.invoice_id || '');
    const branch = validBranch(row.branch || row.branchCode || row.branch_code);
    if (!invoiceId) continue;
    const key = `${branch || ''}:${invoiceId}`;
    const current = costByInvoice.get(key) || { cost: 0, rows: 0, complete: true };
    current.rows += 1;
    current.cost += firstNumber(row.totalCost, row.total_cost, row.cost) ?? 0;
    if (row.complete !== true) current.complete = false;
    costByInvoice.set(key, current);
  }
  const invoiceCosts = normalizedInvoices.map((invoice) => {
    const match = costByInvoice.get(`${invoice.branch || ''}:${invoice.id}`);
    return { invoice, cost: match?.complete ? roundMoney(match.cost) : null };
  });
  const costCoveredInvoices = invoiceCosts.filter((row) => row.cost !== null);
  const coverage = normalizedInvoices.length ? safePercent(costCoveredInvoices.length, normalizedInvoices.length) : null;
  const grossProfitAvailable = normalizedInvoices.length > 0 && costCoveredInvoices.length === normalizedInvoices.length;
  const costOfGoodsSold = grossProfitAvailable ? roundMoney(costCoveredInvoices.reduce((sum, row) => sum + row.cost, 0)) : null;
  const grossProfit = grossProfitAvailable ? roundMoney(netSales - costOfGoodsSold) : null;

  const movementTypeMap = new Map();
  for (const row of filteredMoves) {
    const type = String(row.type || row.movementType || 'غير محدد');
    const current = movementTypeMap.get(type) || { type, movements: 0, quantity: 0 };
    current.movements += 1;
    current.quantity += firstNumber(row.qty, row.quantity) ?? 0;
    movementTypeMap.set(type, current);
  }
  const movementByType = [...movementTypeMap.values()].map((row) => ({ ...row, quantity: roundMoney(row.quantity) }));

  const operatingExpenses = sumAmounts(filteredExpenses, ['amount','total','totalAmount','value']);
  const purchaseSpend = sumAmounts(filteredPurchases, ['total','totalAmount','amount','grandTotal','value']);
  const expensesByCategory = groupAmounts(filteredExpenses, ['category','type'], ['amount','total','totalAmount','value']);
  const purchasesByCategory = groupAmounts(filteredPurchases, ['category','type'], ['total','totalAmount','amount','grandTotal','value']);

  let cashIn = 0, cashOut = 0, unclassifiedCashMovements = 0;
  for (const row of filteredCashMovements) {
    const amount = Math.abs(firstNumber(row.amount,row.value,row.total) ?? 0);
    const direction = String(row.direction || row.type || row.movementType || '').toLowerCase();
    if (['in','deposit','income','inflow','قبض','إيداع','ايداع','داخل','توريد'].some((key) => direction.includes(key))) cashIn += amount;
    else if (['out','withdraw','expense','outflow','صرف','سحب','خارج','مصروف'].some((key) => direction.includes(key))) cashOut += amount;
    else unclassifiedCashMovements += 1;
  }
  cashIn = roundMoney(cashIn); cashOut = roundMoney(cashOut);

  const reservationStatuses = filteredReservations.reduce((acc, row) => {
    const status = String(row.status || row.state || 'unknown').toLowerCase();
    acc.total += 1;
    if (['no_show','no-show','noshow','لم يحضر','لم يحضر العميل','غائب'].includes(status)) acc.noShow += 1;
    else if (['cancelled','canceled','ملغي','ملغى'].includes(status)) acc.cancelled += 1;
    else if (['arrived','completed','done','حضر','مكتمل'].includes(status)) acc.arrived += 1;
    else if (['confirmed','approved','مؤكد','مؤكدة'].includes(status)) acc.confirmed += 1;
    else acc.other += 1;
    return acc;
  }, { total: 0, noShow: 0, cancelled: 0, arrived: 0, confirmed: 0, other: 0 });

  let attendanceMinutes = 0, attendanceCompleted = 0, attendanceOpen = 0;
  for (const row of filteredAttendance) {
    const start = normalizeDate(row.checkInAt || row.check_in_at || row.startAt);
    const end = normalizeDate(row.checkOutAt || row.check_out_at || row.endAt);
    if (start && end && end >= start) { attendanceMinutes += (end - start) / 60000; attendanceCompleted += 1; }
    else if (start && !end) attendanceOpen += 1;
  }

  const shiftStats = filteredShifts.reduce((acc, row) => {
    acc.total += 1;
    const closed = Boolean(row.closedAt || row.closed_at || ['closed','completed','مغلقة','مغلق'].includes(String(row.status || '').toLowerCase()));
    if (closed) acc.closed += 1; else acc.open += 1;
    const variance = firstNumber(row.variance,row.cashVariance,row.difference);
    if (variance !== null) { acc.variance += variance; acc.varianceAbs += Math.abs(variance); }
    return acc;
  }, { total: 0, open: 0, closed: 0, variance: 0, varianceAbs: 0 });
  shiftStats.variance = roundMoney(shiftStats.variance);
  shiftStats.varianceAbs = roundMoney(shiftStats.varianceAbs);

  let maintenanceOpen = 0, maintenanceCompleted = 0, maintenanceActualCost = 0, maintenancePaid = 0, maintenanceOutstanding = 0, maintenanceCostRows = 0;
  for (const row of filteredMaintenance) {
    const status = String(row.status || row.state || '').toLowerCase();
    if (['open','pending','in_progress','in-progress','مفتوح','قيد التنفيذ','جديد'].includes(status)) maintenanceOpen += 1;
    if (['closed','completed','done','مكتمل','مغلق'].includes(status)) maintenanceCompleted += 1;
    const actual = firstNumber(row.actualCost,row.actual_cost,row.cost,row.totalCost);
    const paymentsTotal = asArray(row.payments).reduce((sum, payment) => sum + (firstNumber(payment.amount,payment.value,payment.paidAmount) ?? 0), 0);
    const paid = firstNumber(row.paidAmount,row.paid_amount,row.paid) ?? paymentsTotal;
    if (actual !== null) {
      maintenanceCostRows += 1;
      maintenanceActualCost += actual;
      maintenancePaid += paid;
      maintenanceOutstanding += Math.max(0,actual-paid);
    }
  }
  maintenanceActualCost = roundMoney(maintenanceActualCost);
  maintenancePaid = roundMoney(maintenancePaid);
  maintenanceOutstanding = roundMoney(maintenanceOutstanding);

  const qualityInvoices = selectedBranch
    ? allInvoices.filter((row) => validBranch(row.branch || row.branchCode) === selectedBranch)
    : allInvoices;
  const dataQuality = {
    validInvoices: normalizedInvoices.length,
    excludedInvoices: qualityInvoices.filter((row) => isExcludedInvoice(row)).length,
    unusableInvoiceRows: qualityInvoices.filter((row) => !isExcludedInvoice(row)).length - normalizedInvoices.length,
    invoicesWithoutBranch: selectedBranch ? null : qualityInvoices.filter((row) => !validBranch(row.branch || row.branchCode)).length,
    invoicesWithoutDate: qualityInvoices.filter((row) => !invoiceDate(row)).length,
    invoicesWithUnknownPaymentState: normalizedInvoices.filter((row) => row.paymentState === 'unknown').length,
    inventoryRows: stockRows.length,
    lowStockRows: lowStock.length,
    payrollRows: payrollRows.length,
    inventoryCostRows: filteredCostRows.length,
    invoiceCostSnapshotRows: filteredCostSnapshots.length,
    invoicesWithCompleteCosts: costCoveredInvoices.length,
    costCoveragePercent: coverage,
    webOrders: filteredWebOrders.filter((row) => !['cancelled', 'canceled', 'deleted'].includes(String(row.status || '').toLowerCase())).length,
    employeeRows: filteredEmployees.length,
    expenseRows: filteredExpenses.length,
    purchaseRows: filteredPurchases.length,
    cashMovementRows: filteredCashMovements.length,
    reservationRows: filteredReservations.length,
    attendanceRows: filteredAttendance.length,
    shiftRows: filteredShifts.length,
    maintenanceRows: filteredMaintenance.length,
    maintenanceCostRows,
    operationRowsMissingBranch: selectedBranch ? null : allOperationalRowsInPeriod.filter((row) => !validBranch(row.branch || row.branchCode || row.branch_code)).length,
    operationRowsMissingDate: allOperationalRowsInBranch.filter((row) => !operationDate(row, ['date','createdAt','created_at','timestamp','at','startAt','start_at','checkInAt','check_in_at','openedAt','startedAt'])).length,
  };

  const result = {
    generatedAt: new Date().toISOString(),
    currency: 'EGP',
    timezone: 'Africa/Cairo',
    filter: { branch: selectedBranch, from, to },
    kpis: {
      invoices: normalizedInvoices.length,
      netSales,
      grossReceipts,
      discounts,
      averageTicket: normalizedInvoices.length ? roundMoney(netSales / normalizedInvoices.length) : 0,
      knownCollected: roundMoney(paidAmountKnown),
      knownOutstanding: roundMoney(knownOutstanding),
      knownPaidInvoices: knownPaidInvoices.length,
      discountRatePercent,
      unpaidInvoices: unpaidInvoices.length,
      partiallyPaidInvoices: partialInvoices.length,
      collectionCoveragePercent: normalizedInvoices.length ? safePercent(knownPaidInvoices.length, normalizedInvoices.length) : null,
      payrollNet,
      payrollToSalesPercent: netSales > 0 ? safePercent(payrollNet, netSales) : null,
      costOfGoodsSold,
      grossProfit,
      grossMarginPercent: grossProfitAvailable && netSales > 0 ? safePercent(grossProfit, netSales) : null,
      operatingExpenses,
      purchaseSpend,
      cashIn,
      cashOut,
      cashNet: roundMoney(cashIn-cashOut),
      reservations: reservationStatuses.total,
      reservationNoShows: reservationStatuses.noShow,
      attendanceHours: roundMoney(attendanceMinutes/60),
      openAttendanceRecords: attendanceOpen,
      openShifts: shiftStats.open,
      cashVariance: shiftStats.varianceAbs,
      openMaintenanceTickets: maintenanceOpen,
      maintenanceActualCost,
      maintenanceOutstanding,
    },
    branches: branchSummaries,
    dailySales,
    topProducts,
    paymentMix,
    orderTypes,
    hourlySales,
    inventory: { totalTracked: stockRows.length, lowStock, rows: stockRows },
    operations: {
      expensesByCategory,
      purchasesByCategory,
      cashMovements: { count: filteredCashMovements.length, cashIn, cashOut, cashNet: roundMoney(cashIn-cashOut), unclassified: unclassifiedCashMovements },
      reservations: reservationStatuses,
      attendance: { records: filteredAttendance.length, completed: attendanceCompleted, open: attendanceOpen, hours: roundMoney(attendanceMinutes/60) },
      shifts: shiftStats,
      maintenance: { count: filteredMaintenance.length, open: maintenanceOpen, completed: maintenanceCompleted, actualCost: maintenanceActualCost, paid: maintenancePaid, outstanding: maintenanceOutstanding },
    },
    movements: {
      count: filteredMoves.length,
      negativeQuantityRows: filteredMoves.filter((row) => (firstNumber(row.qty, row.quantity) ?? 0) < 0).length,
      byType: movementByType,
    },
    dataQuality,
    forecast: buildSalesForecast(normalizedInvoices),
  };
  result.insights = buildInsights(result);
  return result;
}

function summarizeInvoices(rows, branchCode) {
  const netSales = roundMoney(rows.reduce((sum, row) => sum + row.netSales, 0));
  const knownPaid = rows.filter((row) => row.paymentState === 'paid');
  return {
    branch: branchCode,
    label: BRANCH_LABELS[branchCode],
    invoices: rows.length,
    netSales,
    averageTicket: rows.length ? roundMoney(netSales / rows.length) : 0,
    knownPaidInvoices: knownPaid.length,
  };
}

/**
 * Forecast is intentionally disabled until at least 20 valid invoices span 14 calendar days.
 * The simple baseline is transparent (weekday averages + recent trend), not an opaque ML claim.
 */
export function buildSalesForecast(invoices, options = {}) {
  const minimumInvoices = options.minimumInvoices ?? 20;
  const minimumSpanDays = options.minimumSpanDays ?? 14;
  const daysAhead = options.daysAhead ?? 7;
  const byDay = new Map();
  for (const invoice of asArray(invoices)) {
    if (isExcludedInvoice(invoice)) continue;
    const day = invoice.day || cairoDayKey(invoice.createdAt || invoice.date || invoice.issuedAt);
    const net = firstNumber(invoice.netSales) ?? invoiceNetSales(invoice);
    if (!day || net === null) continue;
    const current = byDay.get(day) || { date: day, sales: 0, count: 0 };
    current.sales += net;
    current.count += 1;
    byDay.set(day, current);
  }
  const sparseHistory = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  const first = sparseHistory[0]?.date;
  const last = sparseHistory.at(-1)?.date;
  const spanDays = first && last ? Math.floor((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86400000) + 1 : 0;
  const invoiceCount = sparseHistory.reduce((sum, row) => sum + row.count, 0);
  const sparseByDate = new Map(sparseHistory.map((row) => [row.date, row]));
  const history = [];
  if (first && spanDays > 0) {
    const startTime = Date.parse(`${first}T00:00:00Z`);
    for (let offset = 0; offset < spanDays; offset += 1) {
      const date = new Date(startTime + offset * 86400000).toISOString().slice(0, 10);
      history.push(sparseByDate.get(date) || { date, sales: 0, count: 0 });
    }
  }
  if (invoiceCount < minimumInvoices || spanDays < minimumSpanDays) {
    return {
      eligible: false,
      method: 'weekday_baseline_with_trend',
      required: { invoices: minimumInvoices, spanDays: minimumSpanDays },
      observed: { invoices: invoiceCount, spanDays },
      reason: invoiceCount < minimumInvoices
        ? `نحتاج إلى ${minimumInvoices} فاتورة صحيحة على الأقل؛ المتاح ${invoiceCount}.`
        : `نحتاج إلى ${minimumSpanDays} يومًا على الأقل من التغطية؛ المتاح ${spanDays}.`,
      days: [],
    };
  }

  const values = history.map((row) => row.sales);
  const recent = values.slice(-7);
  const previous = values.slice(-14, -7);
  const recentMean = recent.reduce((a, b) => a + b, 0) / recent.length;
  const previousMean = previous.length ? previous.reduce((a, b) => a + b, 0) / previous.length : recentMean;
  const rawTrend = previousMean > 0 ? (recentMean - previousMean) / previousMean : 0;
  const trend = Math.max(-0.2, Math.min(0.2, rawTrend));
  const weekdayMap = new Map();
  for (const row of history) {
    const weekday = new Date(`${row.date}T12:00:00Z`).getUTCDay();
    const stats = weekdayMap.get(weekday) || { sum: 0, count: 0 };
    stats.sum += row.sales;
    stats.count += 1;
    weekdayMap.set(weekday, stats);
  }
  const days = [];
  const lastDate = new Date(`${last}T12:00:00Z`);
  for (let index = 1; index <= daysAhead; index += 1) {
    const date = new Date(lastDate.getTime() + index * 86400000);
    const key = date.toISOString().slice(0, 10);
    const weekday = date.getUTCDay();
    const stats = weekdayMap.get(weekday);
    const baseline = stats ? stats.sum / stats.count : recentMean;
    const trendWeight = index / Math.max(daysAhead, 1);
    days.push({ date: key, expectedSales: roundMoney(Math.max(0, baseline * (1 + trend * trendWeight))) });
  }
  return {
    eligible: true,
    method: 'weekday_baseline_with_capped_7_day_trend',
    confidence: invoiceCount >= 60 && spanDays >= 42 ? 'medium' : 'low',
    observed: { invoices: invoiceCount, spanDays },
    disclaimer: 'تقدير تشغيلي مبسط، وليس ضمانًا للمبيعات أو توصية مالية.',
    days,
  };
}

export function buildInsights(analytics) {
  const insights = [];
  const q = analytics.dataQuality;
  if (q.inventoryCostRows === 0 || q.invoiceCostSnapshotRows === 0) {
    insights.push({
      id: 'profitability-data-gap', severity: 'warning', category: 'finance',
      title: 'الربحية غير قابلة للحساب بعد',
      message: 'تكلفة المخزون ولقطات تكلفة الفواتير غير متوفرة؛ لذلك لا يظهر النظام مجمل الربح أو هامش الربح.',
      action: 'استكمل تكلفة المكونات ووثّق تكلفة الأصناف من حساب المالك المخوّل قبل اعتماد تقارير الربحية.',
    });
  }
  if (q.validInvoices < 20) {
    insights.push({
      id: 'sales-history-thin', severity: 'info', category: 'analytics',
      title: 'سجل المبيعات لا يكفي للتنبؤ',
      message: `المتاح ${q.validInvoices} فاتورة صحيحة فقط في الفترة المحددة؛ التوقع الآلي متوقف حتى تتوفر عينة كافية.`,
      action: 'استمر في تسجيل الفواتير بصورة منتظمة ثم راجع التوقع بعد اكتمال العينة.',
    });
  }
  if (q.lowStockRows > 0) {
    insights.push({
      id: 'low-stock', severity: 'warning', category: 'inventory',
      title: 'أصناف وصلت إلى حد إعادة الطلب',
      message: `${q.lowStockRows} صنفًا عند الحد الأدنى أو أقل منه.`,
      action: 'راجع الكميات الفعلية قبل إنشاء طلب شراء أو تحويل مخزون.',
    });
  }
  if (analytics.kpis.unpaidInvoices > 0 || analytics.kpis.partiallyPaidInvoices > 0) {
    insights.push({
      id: 'collection-follow-up', severity: 'warning', category: 'finance',
      title: 'فواتير تحتاج متابعة تحصيل',
      message: `فواتير غير مدفوعة: ${analytics.kpis.unpaidInvoices}، وفواتير مدفوعة جزئيًا: ${analytics.kpis.partiallyPaidInvoices}؛ المبالغ المعروفة غير المحصلة ${analytics.kpis.knownOutstanding} جنيه.`,
      action: 'راجع حالة كل فاتورة وإثباتات الدفع قبل التواصل مع العميل أو تسجيل التحصيل.',
    });
  }
  if (analytics.hourlySales.length > 0) {
    const peak = [...analytics.hourlySales].sort((a, b) => b.invoices - a.invoices).slice(0, 3);
    insights.push({
      id: 'peak-hours-review', severity: 'info', category: 'operations',
      title: 'راجع توزيع الورديات حسب ساعات الذروة',
      message: `أعلى ساعات الحركة المسجلة: ${peak.map((row) => `${String(row.hour).padStart(2, '0')}:00 (${row.invoices} فاتورة)`).join('، ')}.`,
      action: 'قارن هذه الساعات بجدول الورديات الفعلي قبل تعديل توزيع الموظفين.',
    });
  }
  if (analytics.kpis.openMaintenanceTickets > 0) {
    insights.push({
      id: 'maintenance-open', severity: 'warning', category: 'operations',
      title: 'تذاكر صيانة مفتوحة',
      message: `${analytics.kpis.openMaintenanceTickets} تذكرة صيانة ما زالت مفتوحة أو قيد التنفيذ.`,
      action: 'راجع المسؤول والموعد المتوقع للإغلاق، وسجل التكلفة الفعلية بعد إتمام العمل.',
    });
  }
  if (analytics.kpis.reservationNoShows > 0) {
    insights.push({
      id: 'reservation-no-shows', severity: 'info', category: 'service',
      title: 'حجوزات لم يحضر أصحابها',
      message: `${analytics.kpis.reservationNoShows} حجزًا مسجلًا كحالة عدم حضور ضمن الفترة.`,
      action: 'راجع سياسة التأكيد والتذكير وسجل الحالة بدقة قبل تعديل قواعد الحجز.',
    });
  }
  if ((analytics.dataQuality.operationRowsMissingDate ?? 0) > 0 || (analytics.dataQuality.operationRowsMissingBranch ?? 0) > 0) {
    insights.push({
      id: 'operation-data-quality', severity: 'warning', category: 'data_quality',
      title: 'سجلات تشغيلية تحتاج تاريخًا أو فرعًا',
      message: `سجلات بلا تاريخ: ${analytics.dataQuality.operationRowsMissingDate ?? 0}، وبلا فرع معروف: ${analytics.dataQuality.operationRowsMissingBranch ?? 'غير متاح في نطاق الفرع'}.`,
      action: 'استكمل التاريخ والفرع في سجلات المصروفات والمشتريات والخزينة والحجوزات والحضور والصيانة.',
    });
  }
  if (analytics.kpis.cashVariance > 0) {
    insights.push({
      id: 'cash-variance', severity: 'warning', category: 'finance',
      title: 'فروق خزينة مسجلة',
      message: `إجمالي القيمة المطلقة لفروق الورديات ${analytics.kpis.cashVariance} جنيه.`,
      action: 'راجع محاضر التسليم والعد الفعلي لكل وردية على حدة؛ لا تعتمد صافي الفروق فقط.',
    });
  }
  if (q.invoicesWithoutDate > 0 || q.invoicesWithoutBranch > 0) {
    insights.push({
      id: 'invoice-data-quality', severity: 'warning', category: 'data_quality',
      title: 'بعض الفواتير تحتاج استكمال بيانات',
      message: `فواتير بلا تاريخ: ${q.invoicesWithoutDate}، وبلا فرع معروف: ${q.invoicesWithoutBranch}.`,
      action: 'صحح بيانات المصدر قبل إدخال هذه السجلات في المقارنة بين الفروع.',
    });
  }
  if (analytics.forecast.eligible) {
    insights.push({
      id: 'forecast-available', severity: 'info', category: 'forecast',
      title: 'التنبؤ التشغيلي أصبح متاحًا',
      message: `تم استيفاء الحد الأدنى من البيانات؛ درجة الثقة ${analytics.forecast.confidence === 'medium' ? 'متوسطة' : 'منخفضة'}.`,
      action: 'قارن التقدير بالمبيعات الفعلية أسبوعيًا ولا تستخدمه وحده لقرارات الشراء.',
    });
  }
  return insights;
}

/**
 * Produces a transparent, prioritized operational checklist from measured POS signals.
 * Recommendations are conditional on observed data; no stock quantities or financial targets are invented.
 */
export function buildOperationalActionPlan(analytics) {
  const actions = [];
  const q = analytics.dataQuality || {};
  const lowStock = analytics.inventory?.lowStock || [];
  const criticalStock = lowStock.filter((row) => row.status === 'critical');
  const add = (id, priority, category, title, reason, action, evidence = []) => {
    actions.push({ id, priority, category, title, reason, action, evidence });
  };

  if (criticalStock.length) {
    add('critical-stock', 'high', 'inventory', 'تحقق من الأصناف الحرجة',
      `${criticalStock.length} صنفًا وصل إلى نصف الحد الأدنى أو أقل.`,
      'تحقق من الكمية الفعلية، ثم قرر الشراء أو التحويل بعد مراجعة حركة الصنف.',
      criticalStock.slice(0, 6).map((row) => ({ label: row.productName, value: `${row.quantity} ${row.unit}` })));
  } else if (lowStock.length) {
    add('low-stock', 'medium', 'inventory', 'راجع إعادة طلب المخزون',
      `${lowStock.length} صنفًا عند الحد الأدنى أو أقل.`,
      'طابق الرصيد المسجل مع المخزون الفعلي قبل إصدار طلب شراء.',
      lowStock.slice(0, 6).map((row) => ({ label: row.productName, value: `${row.quantity} ${row.unit}` })));
  }

  if (analytics.kpis.knownOutstanding > 0) {
    add('collection-follow-up', 'high', 'finance', 'راجع الفواتير غير المحصلة',
      `المبالغ المعروفة غير المحصلة ${analytics.kpis.knownOutstanding} جنيه عبر ${analytics.kpis.unpaidInvoices + analytics.kpis.partiallyPaidInvoices} فاتورة غير مكتملة السداد.`,
      'راجع كل فاتورة وإثبات الدفع وسجل التحصيل الفعلي فقط.',
      [{ label: 'غير مدفوعة', value: analytics.kpis.unpaidInvoices }, { label: 'مدفوعة جزئيًا', value: analytics.kpis.partiallyPaidInvoices }]);
  }

  if (analytics.kpis.grossProfit === null) {
    add('complete-cost-data', 'high', 'finance', 'أكمل بيانات التكلفة قبل اعتماد الربحية',
      `تغطية تكلفة الفواتير الحالية ${analytics.dataQuality.costCoveragePercent ?? 0}%.`,
      'أكمل تكلفة المكونات ولقطات تكلفة الفواتير من حساب المالك المخوّل؛ لا تعتمد هامش ربح غير مكتمل.',
      [{ label: 'لقطات التكلفة', value: q.invoiceCostSnapshotRows ?? 0 }, { label: 'فواتير صالحة', value: q.validInvoices ?? 0 }]);
  }

  if ((q.invoicesWithUnknownPaymentState ?? 0) > 0) {
    add('payment-state-cleanup', 'medium', 'data_quality', 'راجع حالات الدفع غير المؤكدة',
      `${q.invoicesWithUnknownPaymentState} فاتورة لا تثبت حالة التحصيل من البيانات المتاحة.`,
      'طابق الفواتير مع سجلات الدفع قبل اعتبارها مدفوعة أو مستحقة.');
  }

  if ((q.invoicesWithoutDate ?? 0) > 0 || (q.invoicesWithoutBranch ?? 0) > 0) {
    add('repair-invoice-data', 'medium', 'data_quality', 'صحح بيانات الفواتير',
      `بلا تاريخ: ${q.invoicesWithoutDate ?? 0}، وبلا فرع: ${q.invoicesWithoutBranch ?? 0}.`,
      'استكمل التاريخ والفرع قبل إدخال السجلات في المقارنات أو التوقعات.');
  }

  if ((q.operationRowsMissingDate ?? 0) > 0 || (q.operationRowsMissingBranch ?? 0) > 0) {
    add('operation-data-quality', 'medium', 'data_quality', 'استكمل بيانات سجلات التشغيل',
      `سجلات بلا تاريخ: ${q.operationRowsMissingDate ?? 0}، وبلا فرع معروف: ${q.operationRowsMissingBranch ?? 'غير متاح في نطاق الفرع'}.`,
      'راجع سجلات المصروفات والمشتريات والخزينة والحجوزات والحضور والصيانة واستكمل الحقول الأساسية.');
  }
  if (analytics.kpis.cashVariance > 0) {
    add('cash-variance-review', 'high', 'finance', 'راجع فروق الخزينة',
      `القيمة المطلقة لفروق الورديات المسجلة ${analytics.kpis.cashVariance} جنيه.`,
      'طابق النقدية الفعلية مع محضر كل وردية، ثم وثّق سبب الفرق واعتماده.');
  }
  if (analytics.kpis.openMaintenanceTickets > 0) {
    add('maintenance-follow-up', 'medium', 'operations', 'تابع تذاكر الصيانة المفتوحة',
      `${analytics.kpis.openMaintenanceTickets} تذكرة مفتوحة أو قيد التنفيذ.`,
      'حدد المسؤول والموعد المتوقع للإغلاق، ثم سجل التكلفة الفعلية بعد التنفيذ.');
  }
  if (analytics.kpis.reservationNoShows > 0) {
    add('reservation-no-show-review', 'low', 'service', 'راجع حالات عدم الحضور للحجوزات',
      `${analytics.kpis.reservationNoShows} حالة عدم حضور مسجلة.`,
      'راجع رسائل التأكيد والتذكير وسجل الحالات قبل تعديل سياسة الحجز.');
  }

  if (!analytics.forecast?.eligible) {
    add('build-sales-history', 'low', 'analytics', 'استمر في بناء سجل مبيعات كافٍ',
      analytics.forecast?.reason || 'لا تتوفر بيانات كافية للتوقع.',
      'سجل الفواتير يوميًا؛ التوقع لا يعمل إلا بعد استيفاء الحد الأدنى للعينة والفترة.');
  } else if (analytics.hourlySales?.length) {
    const peak = [...analytics.hourlySales].sort((a, b) => b.invoices - a.invoices).slice(0, 3);
    add('review-staffing-peaks', 'low', 'operations', 'راجع تغطية ساعات الذروة',
      peak.map((row) => `${String(row.hour).padStart(2, '0')}:00 · ${row.invoices} فاتورة`).join('، '),
      'قارن ضغط الطلبات بتوزيع الورديات الفعلي؛ لا تغيّر الجدول اعتمادًا على يوم واحد.');
  }

  const rank = { high: 0, medium: 1, low: 2 };
  actions.sort((a, b) => rank[a.priority] - rank[b.priority]);
  return {
    generatedAt: analytics.generatedAt,
    branch: analytics.filter?.branch || null,
    actionCount: actions.length,
    highPriorityCount: actions.filter((row) => row.priority === 'high').length,
    actions,
    disclaimer: 'هذه قائمة متابعة تشغيلية مبنية على السجلات المتاحة، وليست بديلًا عن الجرد أو المراجعة المحاسبية.',
  };
}

/** A local, deterministic management copilot. It does not call an external AI service. */
export function answerManagerQuestion(question, analytics) {
  const q = String(question || '').trim().toLowerCase();
  if (!q) return { intent: 'empty', title: 'اكتب سؤالك', answer: 'اكتب سؤالًا عن المبيعات أو المخزون أو الفروع أو جودة البيانات.', evidence: [] };

  if (/أولويات|خطة اليوم|ماذا أفعل|أعمل إيه|توصيات|إجراءات|action plan|priorities/.test(q)) {
    const plan = buildOperationalActionPlan(analytics);
    return {
      intent: 'action_plan', title: 'خطة المتابعة التشغيلية',
      answer: plan.actionCount ? `هناك ${plan.actionCount} نقاط متابعة، منها ${plan.highPriorityCount} ذات أولوية مرتفعة.` : 'لا توجد نقاط متابعة آلية من البيانات الحالية؛ استمر في المراجعة الدورية.',
      evidence: plan.actions.map((row) => ({ label: row.title, value: row.reason })),
      actions: plan.actions,
      limitation: plan.disclaimer,
    };
  }
  if (/مصروفات|نفقات|expense/.test(q)) {
    return {
      intent: 'expenses', title: 'تحليل المصروفات التشغيلية',
      answer: `المصروفات المسجلة ${analytics.kpis.operatingExpenses} جنيه عبر ${analytics.dataQuality.expenseRows} سجل.`,
      evidence: analytics.operations.expensesByCategory.map((row) => ({ label: row.label, value: `${row.amount} ج.م · ${row.count} سجل` })),
      limitation: 'يعتمد الإجمالي على حقول المبلغ المتاحة في سجلات المصروفات، ولا يثبت وحده صحة المستند أو تصنيفه.',
    };
  }
  if (/مشتريات|توريد|purchase/.test(q)) {
    return {
      intent: 'purchases', title: 'تحليل المشتريات والتوريد',
      answer: `إجمالي المشتريات المسجلة ${analytics.kpis.purchaseSpend} جنيه عبر ${analytics.dataQuality.purchaseRows} سجل.`,
      evidence: analytics.operations.purchasesByCategory.map((row) => ({ label: row.label, value: `${row.amount} ج.م · ${row.count} سجل` })),
      limitation: 'لا يمثل الإجمالي التزامات الموردين أو الرصيد المستحق إلا إذا كانت سجلات الشراء تحتوي على القيم الصحيحة.',
    };
  }
  if (/خزنة|حركة نقدية|حركات نقدية|cash movement|cash flow/.test(q)) {
    return {
      intent: 'cash_movements', title: 'تحليل حركة الخزينة',
      answer: `إيداعات مسجلة ${analytics.kpis.cashIn} جنيه، وسحوبات ${analytics.kpis.cashOut} جنيه، وصافي الحركة ${analytics.kpis.cashNet} جنيه. فروق الورديات المسجلة ${analytics.kpis.cashVariance} جنيه.`,
      evidence: [{ label: 'عدد حركات الخزينة', value: analytics.operations.cashMovements.count }, { label: 'حركات غير مصنفة', value: analytics.operations.cashMovements.unclassified }, { label: 'فروق الورديات', value: `${analytics.kpis.cashVariance} ج.م` }],
      limitation: 'صافي الحركة ليس رصيد الخزينة؛ يلزم رصيد افتتاحي وتسويات وإثباتات نقدية لحساب الرصيد.',
    };
  }
  if (/حجوزات|حجز|لم يحضر|no.show|reservation/.test(q)) {
    const r = analytics.operations.reservations;
    return {
      intent: 'reservations', title: 'تحليل الحجوزات',
      answer: `إجمالي الحجوزات ${r.total}؛ مؤكدة ${r.confirmed}؛ حضر أصحابها ${r.arrived}؛ ملغاة ${r.cancelled}؛ عدم حضور ${r.noShow}.`,
      evidence: Object.entries(r).map(([label, value]) => ({ label, value })),
      limitation: 'التحليل يعتمد على حالة الحجز المخزنة، ولا يثبت عدد الزوار الفعلي ما لم يتم تحديث حالة الوصول.',
    };
  }
  if (/صيانة|أعطال|عطل|maintenance/.test(q)) {
    return {
      intent: 'maintenance', title: 'تحليل الصيانة',
      answer: `تذاكر الصيانة المفتوحة ${analytics.kpis.openMaintenanceTickets}، والتكلفة الفعلية المسجلة ${analytics.kpis.maintenanceActualCost} جنيه، والمتبقي المعروف ${analytics.kpis.maintenanceOutstanding} جنيه.`,
      evidence: [{ label: 'إجمالي التذاكر', value: analytics.operations.maintenance.count }, { label: 'مكتملة', value: analytics.operations.maintenance.completed }, { label: 'تكلفة مدفوعة', value: `${analytics.operations.maintenance.paid} ج.م` }],
      limitation: 'المتبقي يحسب فقط من التكلفة الفعلية والمبلغ المدفوع المسجلين؛ القيم الناقصة لا تُقدّر.',
    };
  }
  if (/حضور|انصراف|ورديات|attendance|shift/.test(q)) {
    return {
      intent: 'attendance', title: 'تحليل الحضور والورديات',
      answer: `سجلات الحضور ${analytics.operations.attendance.records}، ساعات العمل المكتملة ${analytics.kpis.attendanceHours}، سجلات حضور مفتوحة ${analytics.kpis.openAttendanceRecords}، ورديات مفتوحة ${analytics.kpis.openShifts}.`,
      evidence: [{ label: 'سجلات مكتملة', value: analytics.operations.attendance.completed }, { label: 'سجلات مفتوحة', value: analytics.operations.attendance.open }, { label: 'فروق الخزينة', value: `${analytics.kpis.cashVariance} ج.م` }],
      limitation: 'ساعات العمل تجمع فقط سجلات لها وقت دخول وخروج صحيحان؛ لا يتم تقدير ساعات السجلات المفتوحة.',
    };
  }
  if (/تحصيل|مستحق|غير مدفوع|ديون|متأخر|collection|unpaid|due/.test(q)) {
    return {
      intent: 'collection', title: 'مراجعة التحصيل',
      answer: `الفواتير غير المدفوعة ${analytics.kpis.unpaidInvoices}، والمدفوعة جزئيًا ${analytics.kpis.partiallyPaidInvoices}، والمبالغ المعروفة غير المحصلة ${analytics.kpis.knownOutstanding} جنيه.`,
      evidence: [
        { label: 'المبالغ المعروفة غير المحصلة', value: `${analytics.kpis.knownOutstanding} ج.م` },
        { label: 'التحصيل المعروف', value: `${analytics.kpis.knownCollected} ج.م` },
        { label: 'حالات الدفع غير المؤكدة', value: analytics.dataQuality.invoicesWithUnknownPaymentState },
      ],
      limitation: 'لا تشمل القيمة الحالات مجهولة الدفع، ولا تعتبر الفاتورة مدفوعة لمجرد وجود طريقة دفع مسجلة.',
    };
  }
  if (/ذروة|ساعات|أكثر وقت|ساعة|peak|hour/.test(q)) {
    const peak = [...analytics.hourlySales].sort((a, b) => b.invoices - a.invoices).slice(0, 5);
    return {
      intent: 'peak_hours', title: 'تحليل ساعات الذروة',
      answer: peak.length ? peak.map((row) => `${String(row.hour).padStart(2, '0')}:00 — ${row.invoices} فاتورة، ${row.netSales} جنيه`).join('؛ ') : 'لا توجد أوقات فواتير كافية للتحليل.',
      evidence: peak.map((row) => ({ label: `${String(row.hour).padStart(2, '0')}:00`, value: `${row.invoices} فاتورة` })),
      limitation: 'التحليل يعتمد على أوقات الفواتير المسجلة، ولا يقيس زمن الانتظار أو عدد العملاء الموجودين دون شراء.',
    };
  }
  if (/رواتب|مرتبات|أجور|payroll/.test(q)) {
    return {
      intent: 'payroll', title: 'مراجعة تكلفة الرواتب',
      answer: `الرواتب المسجلة ${analytics.kpis.payrollNet} جنيه${analytics.kpis.payrollToSalesPercent === null ? '؛ لا تتوفر مبيعات كافية لحساب النسبة.' : `، وتمثل ${analytics.kpis.payrollToSalesPercent}% من صافي المبيعات المسجلة.`}`,
      evidence: [{ label: 'الرواتب المسجلة', value: `${analytics.kpis.payrollNet} ج.م` }, { label: 'عدد سجلات الرواتب', value: analytics.dataQuality.payrollRows }],
      limitation: 'هذه نسبة وصفية وليست حكمًا على كفاءة العمالة؛ يجب مراعاة ساعات التشغيل والورديات والإيرادات الفعلية.',
    };
  }
  if (/خصم|خصومات|discount/.test(q)) {
    return {
      intent: 'discounts', title: 'تحليل الخصومات',
      answer: `إجمالي الخصومات ${analytics.kpis.discounts} جنيه، ونسبتها ${analytics.kpis.discountRatePercent ?? 0}% من المبيعات قبل الخصم ضمن البيانات المتاحة.`,
      evidence: [{ label: 'الخصومات', value: `${analytics.kpis.discounts} ج.م` }, { label: 'نسبة الخصم', value: `${analytics.kpis.discountRatePercent ?? 0}%` }],
      limitation: 'لا يحدد التحليل ما إذا كان الخصم مصرحًا به؛ راجع سبب كل خصم وصلاحية اعتماده.',
    };
  }
  if (/جودة|اكتمال|بيانات ناقصة|data quality/.test(q)) {
    return {
      intent: 'data_quality', title: 'جودة البيانات',
      answer: `فواتير صالحة ${analytics.dataQuality.validInvoices}، بلا تاريخ ${analytics.dataQuality.invoicesWithoutDate}، بلا فرع ${analytics.dataQuality.invoicesWithoutBranch ?? 'غير متاح في نطاق الفرع'}، وحالة دفع غير مؤكدة ${analytics.dataQuality.invoicesWithUnknownPaymentState}.`,
      evidence: Object.entries(analytics.dataQuality).map(([label, value]) => ({ label, value: value === null ? 'غير متاح في نطاق الفرع' : value })),
      limitation: 'التحليل يصف السجلات المتاحة فقط؛ لا يثبت اكتمال كل العمليات التي تمت فعليًا في الفرع.',
    };
  }
  if (/نوع الطلب|طلبات|دليفري|استلام|داخل الكافيه|order type/.test(q)) {
    return {
      intent: 'order_types', title: 'تحليل أنواع الطلبات',
      answer: analytics.orderTypes.length ? analytics.orderTypes.map((row) => `${row.label}: ${row.invoices} فاتورة، ${row.netSales} جنيه`).join('؛ ') : 'لا توجد أنواع طلبات مسجلة في الفواتير المتاحة.',
      evidence: analytics.orderTypes.map((row) => ({ label: row.label, value: `${row.invoices} فاتورة · ${row.netSales} ج.م` })),
      limitation: 'يعتمد التحليل على قيمة نوع الطلب المخزنة داخل الفاتورة.',
    };
  }
  if (/طريقة الدفع|طرق الدفع|نقدي|بطاقة|payment method|payment mix/.test(q)) {
    return {
      intent: 'payment_mix', title: 'تحليل طرق الدفع',
      answer: analytics.paymentMix.length ? analytics.paymentMix.map((row) => `${row.label}: ${row.invoices} فاتورة، ${row.netSales} جنيه`).join('؛ ') : 'لا توجد طرق دفع مسجلة.',
      evidence: analytics.paymentMix.map((row) => ({ label: row.label, value: `${row.invoices} فاتورة · ${row.netSales} ج.م` })),
      limitation: 'طريقة الدفع لا تثبت وحدها أن المبلغ تم تحصيله؛ راجع حالة السداد.',
    };
  }

  if (/مخزون|ناقص|نفد|إعادة طلب|stock|inventory|reorder/.test(q)) {
    const rows = analytics.inventory.lowStock;
    return {
      intent: 'inventory', title: 'مراجعة المخزون',
      answer: rows.length ? `يوجد ${rows.length} صنفًا عند الحد الأدنى أو أقل. راجع الكميات الفعلية قبل الشراء.` : 'لا تظهر أصناف تحت الحد الأدنى ضمن السجلات المتاحة.',
      evidence: rows.slice(0, 8).map((row) => ({ label: row.productName, value: `${row.quantity} ${row.unit}` })),
      limitation: 'النتيجة تعتمد على آخر كميات متزامنة؛ لا تثبت وجود المخزون الفعلي على الرف.',
    };
  }
  if (/ربح|هامش|تكلف|profit|margin|cost/.test(q)) {
    return {
      intent: 'profitability', title: 'تحليل الربحية',
      answer: analytics.kpis.grossProfit === null
        ? 'لا يمكن حساب الربح أو الهامش بثقة؛ تكلفة المكونات ولقطات تكلفة الفواتير غير مكتملة.'
        : `مجمل الربح المسجل ${roundMoney(analytics.kpis.grossProfit)} جنيه.`,
      evidence: [
        { label: 'سجلات تكلفة المخزون', value: analytics.dataQuality.inventoryCostRows },
        { label: 'لقطات تكلفة الفواتير', value: analytics.dataQuality.invoiceCostSnapshotRows },
      { label: 'تغطية تكلفة الفواتير', value: `${analytics.dataQuality.costCoveragePercent ?? 0}%` },
      ],
      limitation: 'لا تستخدم إجمالي الفاتورة أو الرواتب وحدهما كبديل لتكلفة البضاعة المباعة.',
    };
  }
  if (/توقع|بكرة|الأسبوع|forecast|predict/.test(q)) {
    return {
      intent: 'forecast', title: 'توقع المبيعات',
      answer: analytics.forecast.eligible
        ? 'التوقع التشغيلي متاح، لكنه تقديري ويجب مراجعته مع المبيعات الفعلية.'
        : `التوقع متوقف حاليًا: ${analytics.forecast.reason}`,
      evidence: analytics.forecast.eligible ? analytics.forecast.days.slice(0, 7).map((row) => ({ label: row.date, value: `${row.expectedSales} ج.م` })) : [],
      limitation: 'لا يوجد وعد بدقة التوقع؛ العينة القليلة أو الموسمية قد تغيّر النتيجة.',
    };
  }
  if (/فرع|الشروق|كفر|branch|compare/.test(q)) {
    if (analytics.filter?.branch) {
      const selected = analytics.branches.find((row) => row.branch === analytics.filter.branch);
      return {
        intent: 'branch_scope', title: 'نطاق الفرع الحالي',
        answer: `التحليل الحالي مقيّد بفرع ${selected?.label || analytics.filter.branch}. لإجراء مقارنة حقيقية، اختر نطاق كل الفروع من حساب المالك.`,
        evidence: selected ? [{ label: selected.label, value: `${selected.invoices} فاتورة · ${selected.netSales} ج.م` }] : [],
        limitation: 'لا يتم عرض بيانات الفرع الآخر في جلسة مدير الفرع.',
      };
    }
    return {
      intent: 'branches', title: 'مقارنة الفروع',
      answer: analytics.branches.map((row) => `${row.label}: ${row.invoices} فاتورة، وصافي مبيعات ${row.netSales} جنيه`).join(' — '),
      evidence: analytics.branches.map((row) => ({ label: row.label, value: `${row.netSales} ج.م` })),
      limitation: 'المقارنة تعكس البيانات المتزامنة فقط؛ غياب سجل أحد الفروع لا يعني توقفه عن العمل.',
    };
  }
  if (/أعلى صنف|الصنف الأكثر|الأصناف الأكثر|الأكثر مبيع|منتج|منتجات|top product|best selling/.test(q)) {
    return {
      intent: 'products', title: 'الأصناف الأعلى حركة',
      answer: analytics.topProducts.length
        ? analytics.topProducts.slice(0, 5).map((row, index) => `${index + 1}) ${row.productName}: ${row.quantity} وحدة`).join(' — ')
        : 'لا توجد تفاصيل أصناف كافية داخل الفواتير المتاحة.',
      evidence: analytics.topProducts.slice(0, 5).map((row) => ({ label: row.productName, value: `${row.quantity} وحدة` })),
      limitation: 'ترتيب الحركة حسب الكمية لا يعني بالضرورة أعلى ربح؛ بيانات التكلفة قد تكون غير مكتملة.',
    };
  }
  if (/مبيعات|فاتور|sales|revenue|بيع/.test(q)) {
    return {
      intent: 'sales', title: 'ملخص المبيعات',
      answer: `عدد الفواتير ${analytics.kpis.invoices}، وصافي المبيعات بعد الخصم وقبل الخدمة والضريبة ${analytics.kpis.netSales} جنيه، ومتوسط الفاتورة ${analytics.kpis.averageTicket} جنيه.`,
      evidence: [
        { label: 'صافي المبيعات', value: `${analytics.kpis.netSales} ج.م` },
        { label: 'الخصومات', value: `${analytics.kpis.discounts} ج.م` },
        { label: 'إجمالي الفواتير', value: analytics.kpis.invoices },
      ],
      limitation: 'المبيعات لا تساوي بالضرورة النقد المحصل؛ راجع حالة السداد لكل فاتورة.',
    };
  }
  return {
    intent: 'general', title: 'مساعد الإدارة التحليلي',
    answer: 'أستطيع إعداد أولويات تشغيلية، ومراجعة التحصيل والخصومات والرواتب، وتحليل ساعات الذروة وطرق الدفع وأنواع الطلبات، إضافة إلى المخزون والربحية والتوقعات ومقارنة الفرعين عند اختيار نطاقهما معًا. لم أجد في السؤال مجالًا محددًا.',
    evidence: analytics.insights.slice(0, 4).map((row) => ({ label: row.title, value: row.message })),
    limitation: 'المساعد الحالي تحليلي محلي قائم على قواعد واضحة، وليس نموذج محادثة خارجيًا.',
  };
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function exportAnalyticsCsv(analytics) {
  const rows = [
    ['المؤشر', 'القيمة', 'الوحدة'],
    ['عدد الفواتير', analytics.kpis.invoices, 'فاتورة'],
    ['صافي المبيعات بعد الخصم وقبل الخدمة والضريبة', analytics.kpis.netSales, 'EGP'],
    ['إجمالي الفواتير شامل الخدمة والضريبة', analytics.kpis.grossReceipts, 'EGP'],
    ['الخصومات', analytics.kpis.discounts, 'EGP'],
    ['متوسط الفاتورة', analytics.kpis.averageTicket, 'EGP'],
    ['التحصيل المعروف فقط', analytics.kpis.knownCollected, 'EGP'],
    ['المبالغ المعروفة غير المحصلة', analytics.kpis.knownOutstanding, 'EGP'],
    ['الفواتير غير المدفوعة', analytics.kpis.unpaidInvoices, 'فاتورة'],
    ['الفواتير المدفوعة جزئيًا', analytics.kpis.partiallyPaidInvoices, 'فاتورة'],
    ['نسبة الخصم', analytics.kpis.discountRatePercent ?? 'غير متاحة', '%'],
    ['تكاليف الرواتب المسجلة', analytics.kpis.payrollNet, 'EGP'],
    ['المصروفات التشغيلية', analytics.kpis.operatingExpenses, 'EGP'],
    ['المشتريات المسجلة', analytics.kpis.purchaseSpend, 'EGP'],
    ['صافي حركة الخزينة', analytics.kpis.cashNet, 'EGP'],
    ['عدد الحجوزات', analytics.kpis.reservations, 'حجز'],
    ['حالات عدم الحضور', analytics.kpis.reservationNoShows, 'حجز'],
    ['ساعات العمل المكتملة', analytics.kpis.attendanceHours, 'ساعة'],
    ['تذاكر الصيانة المفتوحة', analytics.kpis.openMaintenanceTickets, 'تذكرة'],
    ['المتبقي المعروف للصيانة', analytics.kpis.maintenanceOutstanding, 'EGP'],
    ['تكلفة البضاعة المباعة', analytics.kpis.costOfGoodsSold ?? 'غير متاحة', 'EGP'],
    ['مجمل الربح', analytics.kpis.grossProfit ?? 'غير متاح', 'EGP'],
    ...analytics.branches.map((branch) => [branch.label, branch.netSales, 'EGP']),
    ...analytics.topProducts.map((product) => [`كمية ${product.productName}`, product.quantity, 'وحدة']),
    ...analytics.topProducts.filter((product) => product.revenue !== null).map((product) => [`مبيعات ${product.productName}`, product.revenue, 'EGP']),
    ...analytics.paymentMix.map((row) => [`مبيعات طريقة الدفع ${row.label}`, row.netSales, 'EGP']),
    ...analytics.orderTypes.map((row) => [`مبيعات نوع الطلب ${row.label}`, row.netSales, 'EGP']),
  ];
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
}

export const PHASE6_BRANCHES = BRANCHES;
export const PHASE6_BRANCH_LABELS = BRANCH_LABELS;
