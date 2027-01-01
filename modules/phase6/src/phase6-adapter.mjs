import { buildAnalytics, answerManagerQuestion, buildOperationalActionPlan, exportAnalyticsCsv } from './phase6-analytics.mjs';

const POS_BRANCH_CODES = Object.freeze({
  'كفر العرب': 'KAFR_EL_ARAB',
  'الشروق 2': 'EL_SHOROUK_2',
});

function normalizePosBranchRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const source = row.branch ?? row.branchCode ?? row.branch_code;
  const normalized = POS_BRANCH_CODES[source] || source;
  return normalized === source ? { ...row } : { ...row, branch: normalized };
}

function normalizePosRows(rows) {
  return Array.isArray(rows) ? rows.map(normalizePosBranchRow) : [];
}

/**
 * Read-only adapter for the existing POS state shape.
 * POS stores branch display labels in Arabic; analytics uses stable branch codes.
 * Copies each row before normalization and never writes to the original state.
 */
export function buildPhase6FromPosState(state = {}, options = {}) {
  const includeCostData = options.includeCostData !== false;
  return buildAnalytics({
    invoices: normalizePosRows(state.invoices),
    inventory: normalizePosRows(state.inventory),
    moves: normalizePosRows(state.moves),
    payroll: normalizePosRows(state.payroll),
    employees: normalizePosRows(state.employees),
    inventoryCosts: includeCostData ? normalizePosRows(state.inventoryCosts) : [],
    invoiceCostSnapshots: includeCostData ? normalizePosRows(state.invoiceCostSnapshots) : [],
    webOrders: normalizePosRows(state.webOrders),
    expenses: normalizePosRows(state.expenses),
    purchases: normalizePosRows(state.purchases),
    cashMovements: normalizePosRows(state.cashMovements),
    reservations: normalizePosRows(state.reservations),
    attendance: normalizePosRows(state.attendance),
    shifts: normalizePosRows(state.shifts),
    maintenanceTickets: normalizePosRows(state.maintenanceTickets),
  }, options);
}

/**
 * Ingests already-authorized sync rows but deliberately strips customer PII before analytics.
 */
export function buildPhase6FromSyncRecords(syncRows = [], options = {}) {
  const allowed = new Set(['invoices', 'inventory', 'moves', 'payroll', 'employees', 'inventoryCosts', 'invoiceCostSnapshots', 'webOrders', 'expenses', 'purchases', 'cashMovements', 'reservations', 'attendance', 'shifts', 'maintenanceTickets']);
  if (options.includeCostData === false) { allowed.delete('inventoryCosts'); allowed.delete('invoiceCostSnapshots'); }
  const sanitized = syncRows.filter((row) => row && allowed.has(row.entity) && row.deleted !== true).map((row) => {
    const payload = { ...(row.payload || {}) };
    if (row.entity === 'invoices') {
      delete payload.customer;
      delete payload.phone;
      delete payload.deliveryAddress;
      delete payload.deliveryRider;
      delete payload.note;
    }
    if (row.entity === 'employees' || row.entity === 'payroll' || row.entity === 'attendance' || row.entity === 'shifts') {
      delete payload.name;
      delete payload.employeeName;
      delete payload.phone;
      delete payload.email;
    }
    if (row.entity === 'reservations') {
      for (const field of ['name','customer','customerName','phone','email','address','notes','specialRequests']) delete payload[field];
    }
    if (['expenses','purchases','cashMovements','maintenanceTickets'].includes(row.entity)) {
      for (const field of ['name','supplier','supplierName','employeeName','createdBy','phone','email','description','details','note','notes']) delete payload[field];
    }
    return { ...row, payload };
  });
  const analytics = buildAnalytics({ syncRecords: sanitized }, options);
  return analytics;
}

export function askPhase6Assistant(question, analytics) {
  return answerManagerQuestion(question, analytics);
}

export function exportPhase6Csv(analytics) {
  return exportAnalyticsCsv(analytics);
}

export function buildPhase6ActionPlan(analytics) {
  return buildOperationalActionPlan(analytics);
}
