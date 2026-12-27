import { buildAnalytics, answerManagerQuestion, exportAnalyticsCsv } from './phase6-analytics.mjs';

/**
 * Read-only adapter for the existing POS state shape. It does not write to localStorage,
 * Supabase, sync queues, invoices, or employee records.
 */
export function buildPhase6FromPosState(state = {}, options = {}) {
  return buildAnalytics({
    invoices: Array.isArray(state.invoices) ? state.invoices : [],
    inventory: Array.isArray(state.inventory) ? state.inventory : [],
    moves: Array.isArray(state.moves) ? state.moves : [],
    payroll: Array.isArray(state.payroll) ? state.payroll : [],
    employees: Array.isArray(state.employees) ? state.employees : [],
    inventoryCosts: Array.isArray(state.inventoryCosts) ? state.inventoryCosts : [],
    invoiceCostSnapshots: Array.isArray(state.invoiceCostSnapshots) ? state.invoiceCostSnapshots : [],
    webOrders: Array.isArray(state.webOrders) ? state.webOrders : [],
  }, options);
}

/**
 * Ingests already-authorized sync rows but deliberately strips customer PII before analytics.
 */
export function buildPhase6FromSyncRecords(syncRows = [], options = {}) {
  const allowed = new Set(['invoices', 'inventory', 'moves', 'payroll', 'employees', 'inventoryCosts', 'invoiceCostSnapshots', 'webOrders']);
  const sanitized = syncRows.filter((row) => row && allowed.has(row.entity) && row.deleted !== true).map((row) => {
    const payload = { ...(row.payload || {}) };
    if (row.entity === 'invoices') {
      delete payload.customer;
      delete payload.phone;
      delete payload.deliveryAddress;
      delete payload.deliveryRider;
      delete payload.note;
    }
    if (row.entity === 'employees' || row.entity === 'payroll') {
      delete payload.name;
      delete payload.employeeName;
      delete payload.phone;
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
