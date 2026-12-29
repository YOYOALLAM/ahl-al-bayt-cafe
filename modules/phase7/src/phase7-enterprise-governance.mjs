/**
 * AHL AL-BAYT CAFE — Phase 7 enterprise governance core.
 * Pure local logic: no network, database, browser storage, messaging, or writes.
 */

export const BRANCH_CODES = Object.freeze(['KAFR_EL_ARAB', 'EL_SHOROUK_2']);
export const BRANCH_STATES = Object.freeze(['draft', 'pilot', 'active', 'suspended']);

export const REQUIRED_READINESS_GATES = Object.freeze([
  'brand_identity',
  'branch_manager_assigned',
  'staff_accounts_verified',
  'pos_acceptance_test',
  'cross_device_sync_test',
  'inventory_opening_checked',
  'finance_costs_verified',
  'backup_restore_test',
  'security_review',
  'staff_training_signed_off',
]);

const ROLE_CAPABILITIES = Object.freeze({
  owner: ['*'],
  org_admin: [
    'view_group_dashboard', 'view_branch_dashboard', 'view_audit_log',
    'manage_branch_profile', 'manage_branch_staff', 'manage_branch_catalog',
    'manage_branch_inventory', 'manage_branch_orders', 'manage_branch_shifts',
    'manage_branch_reports', 'manage_branch_onboarding', 'export_branch_summary',
  ],
  branch_manager: [
    'view_branch_dashboard', 'view_audit_log', 'manage_branch_profile',
    'manage_branch_staff', 'manage_branch_catalog', 'manage_branch_inventory',
    'manage_branch_orders', 'manage_branch_shifts', 'manage_branch_reports',
    'manage_branch_onboarding', 'export_branch_summary',
  ],
  finance_manager: [
    'view_group_dashboard', 'view_branch_dashboard', 'view_finance_reports',
    'manage_branch_payroll', 'manage_branch_expenses', 'export_branch_summary',
  ],
  auditor: ['view_group_dashboard', 'view_branch_dashboard', 'view_audit_log', 'view_finance_reports', 'export_branch_summary'],
  cashier: ['view_branch_dashboard', 'manage_branch_orders', 'manage_branch_shifts'],
  kitchen: ['view_branch_dashboard', 'manage_branch_kitchen'],
  delivery: ['view_branch_dashboard', 'manage_branch_delivery'],
  support: ['view_branch_dashboard', 'view_audit_log'],
});

const OWNER_ONLY_ACTIONS = new Set([
  'manage_global_settings', 'change_tax_rates', 'change_service_rates',
  'manage_role_templates', 'grant_global_access', 'create_organization',
  'delete_branch', 'export_all_data', 'manage_security_policy',
  'approve_branch_activation', 'restore_production_backup',
]);

const SENSITIVE_KEYS = /(?:^(?:name|username|user_name|staff_name|rider_name)$|password|passcode|pin|secret|token|authorization|cookie|phone|mobile|email|address|customer.?name|employee.?name|staff.?name|rider.?name|full.?name|contact.?name|employee.?phone|customer.?phone|phone.?number|mobile.?number|email.?address|delivery.?address|national.?id|national.?number|date.?of.?birth|birth.?date|card|iban|account.?number|customer.?id|employee.?id)/i;

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function validBranchCode(code) {
  return typeof code === 'string' && BRANCH_CODES.includes(code);
}

export function getRoleCapabilities(role) {
  return [...(ROLE_CAPABILITIES[role] ?? [])];
}

export function canAccessBranch(membership, branchCode, capability) {
  const m = asObject(membership);
  if (m.active === false || !validBranchCode(branchCode) || typeof capability !== 'string' || !capability.trim()) return false;
  if (m.role === 'owner') return true;
  if (m.branch_code !== branchCode && m.branchCode !== branchCode) return false;
  const caps = ROLE_CAPABILITIES[m.role] ?? [];
  return caps.includes('*') || caps.includes(capability);
}

export function authorizeGovernanceAction(membership, branchCode, action) {
  const m = asObject(membership);
  if (typeof action !== 'string' || !action.trim()) return { allowed: false, reason: 'invalid_action' };
  if (m.active === false) return { allowed: false, reason: 'membership_inactive' };
  if (OWNER_ONLY_ACTIONS.has(action)) {
    const allowed = m.role === 'owner';
    return { allowed, reason: allowed ? 'owner_authorized' : 'owner_approval_required' };
  }
  if (action.startsWith('manage_branch_') || action === 'export_branch_summary' || action === 'view_branch_dashboard') {
    const allowed = canAccessBranch(m, branchCode, action);
    return { allowed, reason: allowed ? 'branch_scope_granted' : 'branch_scope_or_role_denied' };
  }
  if (action === 'view_audit_log' && ['branch_manager', 'support'].includes(m.role)) {
    const allowed = canAccessBranch(m, branchCode, action);
    return { allowed, reason: allowed ? 'branch_audit_scope_granted' : 'branch_audit_scope_denied' };
  }
  if (action === 'view_group_dashboard' || action === 'view_audit_log' || action === 'view_finance_reports') {
    const caps = ROLE_CAPABILITIES[m.role] ?? [];
    const allowed = m.role === 'owner' || caps.includes(action);
    return { allowed, reason: allowed ? 'group_capability_granted' : 'group_capability_denied' };
  }
  return { allowed: false, reason: 'unknown_or_unregistered_action' };
}

export function evaluateBranchReadiness(branch, gates = {}) {
  const b = asObject(branch);
  const g = asObject(gates);
  const evaluated = REQUIRED_READINESS_GATES.map((key) => ({ key, passed: g[key] === true }));
  const passed = evaluated.filter((x) => x.passed).length;
  const total = evaluated.length;
  const missing = evaluated.filter((x) => !x.passed).map((x) => x.key);
  const identityValid = typeof b.name === 'string' && b.name.trim().length >= 2 && validBranchCode(b.code);
  const score = Math.round((passed / total) * 100);
  const readyForPilot = identityValid && [
    'brand_identity', 'branch_manager_assigned', 'staff_accounts_verified',
    'pos_acceptance_test', 'security_review', 'staff_training_signed_off',
  ].every((k) => g[k] === true);
  const readyForActivation = identityValid && missing.length === 0;
  return {
    branchCode: validBranchCode(b.code) ? b.code : null,
    branchName: typeof b.name === 'string' ? b.name.trim() : '',
    identityValid,
    score,
    passed,
    total,
    readyForPilot,
    readyForActivation,
    suggestedState: readyForActivation ? 'active' : readyForPilot ? 'pilot' : 'draft',
    missing,
    gates: evaluated,
  };
}

export function transitionBranchState(currentState, nextState, readiness = {}) {
  if (!BRANCH_STATES.includes(currentState) || !BRANCH_STATES.includes(nextState)) {
    return { allowed: false, reason: 'invalid_state' };
  }
  if (currentState === nextState) return { allowed: true, reason: 'no_change' };
  const transitions = {
    draft: ['pilot', 'suspended'],
    pilot: ['draft', 'active', 'suspended'],
    active: ['suspended'],
    suspended: ['draft', 'pilot'],
  };
  if (!transitions[currentState].includes(nextState)) return { allowed: false, reason: 'transition_not_allowed' };
  if (nextState === 'pilot' && readiness.readyForPilot !== true) return { allowed: false, reason: 'pilot_gates_incomplete' };
  if (nextState === 'active' && readiness.readyForActivation !== true) return { allowed: false, reason: 'activation_gates_incomplete' };
  return { allowed: true, reason: 'transition_allowed' };
}

export function createBranchDraft(input, existingBranches = []) {
  const b = asObject(input);
  const code = String(b.code ?? '').trim();
  const name = String(b.name ?? '').trim();
  const knownCodes = new Set(existingBranches.map((x) => x?.code).filter(Boolean));
  const errors = [];
  if (!validBranchCode(code)) errors.push('branch_code_not_in_approved_registry');
  if (knownCodes.has(code)) errors.push('branch_code_already_registered');
  if (name.length < 2 || name.length > 80) errors.push('branch_name_invalid');
  if (typeof b.city !== 'string' || b.city.trim().length < 2) errors.push('branch_city_required');
  if (typeof b.managerEmployeeKey !== 'string' || b.managerEmployeeKey.trim().length < 2) errors.push('branch_manager_key_required');
  return {
    valid: errors.length === 0,
    errors,
    draft: errors.length ? null : {
      code, name, city: b.city.trim(), managerEmployeeKey: b.managerEmployeeKey.trim(),
      state: 'draft', createdLocally: true, requiresOwnerApproval: true,
    },
  };
}

export function redactSensitive(value) {
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    // defineProperty avoids the special __proto__ setter when copying untrusted keys.
    Object.defineProperty(out, key, {
      value: SENSITIVE_KEYS.test(key) ? '[REDACTED]' : redactSensitive(child),
      enumerable: true, configurable: true, writable: true,
    });
  }
  return out;
}

export function createGovernanceAuditEvent({ action, actorRole, branchCode = null, outcome = 'recorded', details = {}, at = new Date().toISOString() } = {}) {
  if (!action || typeof action !== 'string') throw new TypeError('action is required');
  if (branchCode !== null && !validBranchCode(branchCode)) throw new TypeError('unsupported branch code');
  const timestamp = new Date(at);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError('invalid audit timestamp');
  return {
    eventId: `local-${timestamp.getTime()}-${action.replace(/[^a-z0-9_-]/gi, '_').slice(0, 32)}`,
    action,
    actorRole: typeof actorRole === 'string' ? actorRole : 'unknown',
    branchCode,
    outcome,
    at: timestamp.toISOString(),
    details: redactSensitive(asObject(details)),
    storage: 'local_preview_only',
  };
}

export function assessScaleReadiness({ branchReadiness = [], activeMemberships = 0, syncFreshnessHours = null, backupRestoreVerified = false, securityReviewed = false } = {}) {
  const branches = Array.isArray(branchReadiness) ? branchReadiness : [];
  const distinctBranchCodes = new Set(branches.map((b) => b?.branchCode).filter(validBranchCode));
  const readyBranchCodes = new Set(branches.filter((b) => b?.readyForActivation === true && validBranchCode(b?.branchCode)).map((b) => b.branchCode));
  const activeBranches = readyBranchCodes.size;
  const checks = [
    { key: 'at_least_two_registered_branches', passed: distinctBranchCodes.size >= 2 },
    { key: 'all_registered_branches_activation_ready', passed: distinctBranchCodes.size >= 2 && activeBranches === distinctBranchCodes.size },
    { key: 'active_memberships_present', passed: Number.isFinite(activeMemberships) && activeMemberships > 0 },
    { key: 'sync_freshness_under_24h', passed: Number.isFinite(syncFreshnessHours) && syncFreshnessHours >= 0 && syncFreshnessHours <= 24 },
    { key: 'backup_restore_verified', passed: backupRestoreVerified === true },
    { key: 'security_reviewed', passed: securityReviewed === true },
  ];
  const score = Math.round(checks.filter((x) => x.passed).length / checks.length * 100);
  return {
    score,
    passed: checks.filter((x) => x.passed).length,
    total: checks.length,
    readyForExpansion: checks.every((x) => x.passed),
    checks,
    missing: checks.filter((x) => !x.passed).map((x) => x.key),
    recommendation: checks.every((x) => x.passed)
      ? 'يمكن بدء دراسة فرع جديد مع مراجعة المالك.'
      : 'لا تعتمد التوسع بعد؛ أغلق بوابات الجاهزية الناقصة أولًا.',
  };
}

export function buildGroupSnapshot({ branches = [], memberships = [], syncRecords = [] } = {}) {
  const branchList = Array.isArray(branches) ? branches : [];
  const memberList = Array.isArray(memberships) ? memberships : [];
  const syncList = Array.isArray(syncRecords) ? syncRecords : [];
  const perBranch = branchList.map((branch) => {
    const code = branch?.code;
    const branchMembers = memberList.filter((m) => (m.branch_code ?? m.branchCode) === code && m.active !== false);
    const records = syncList.filter((r) => (r.branch_code ?? r.branchCode) === code && r.deleted !== true);
    const countsByEntity = {};
    for (const record of records) {
      const entity = typeof record.entity === 'string' ? record.entity : 'unknown';
      countsByEntity[entity] = (countsByEntity[entity] ?? 0) + 1;
    }
    return { code, name: branch?.name ?? code, activeMemberships: branchMembers.length, activeSyncRecords: records.length, countsByEntity };
  });
  return {
    branchCount: branchList.length,
    activeMemberships: memberList.filter((m) => m.active !== false).length,
    activeSyncRecords: syncList.filter((r) => r.deleted !== true).length,
    branches: perBranch,
    generatedAt: new Date().toISOString(),
    dataScope: 'aggregate_only_no_customer_or_employee_details',
  };
}

export function detectGovernanceRisks({ branches = [], memberships = [], syncHealth = {}, backupRestoreVerified = false, securityReviewed = false } = {}) {
  const risks = [];
  const branchList = Array.isArray(branches) ? branches : [];
  const memberList = Array.isArray(memberships) ? memberships : [];
  if (branchList.length === 0) risks.push({ severity: 'critical', code: 'no_branch_registry', message: 'لا يوجد سجل فروع معتمد.' });
  for (const branch of branchList) {
    const code = branch?.code;
    if (!memberList.some((m) => (m.branch_code ?? m.branchCode) === code && m.active !== false && ['owner', 'org_admin', 'branch_manager'].includes(m.role))) {
      risks.push({ severity: 'high', code: 'branch_without_manager', branchCode: code, message: 'لا يوجد مسؤول نشط بصلاحية إدارة هذا الفرع.' });
    }
  }
  if (syncHealth.staleBranches?.length) risks.push({ severity: 'high', code: 'stale_sync', branches: [...syncHealth.staleBranches], message: 'توجد فروع بمزامنة متأخرة.' });
  if (backupRestoreVerified !== true) risks.push({ severity: 'critical', code: 'backup_restore_unverified', message: 'اختبار استعادة النسخة الاحتياطية غير موثق.' });
  if (securityReviewed !== true) risks.push({ severity: 'high', code: 'security_review_missing', message: 'مراجعة الأمان غير مكتملة.' });
  return risks;
}

export function mergePhase7LocalState(existingState, patch = {}) {
  const existing = asObject(existingState);
  const incoming = asObject(patch);
  return {
    ...existing,
    enterpriseBranchDrafts: Array.isArray(incoming.enterpriseBranchDrafts) ? incoming.enterpriseBranchDrafts : (Array.isArray(existing.enterpriseBranchDrafts) ? existing.enterpriseBranchDrafts : []),
    governanceAuditPreview: Array.isArray(incoming.governanceAuditPreview) ? incoming.governanceAuditPreview : (Array.isArray(existing.governanceAuditPreview) ? existing.governanceAuditPreview : []),
    enterpriseReadiness: incoming.enterpriseReadiness ?? existing.enterpriseReadiness ?? {},
  };
}

export function groupSummaryCsv(snapshot) {
  const rows = [['Branch Code', 'Branch Name', 'Active Memberships', 'Active Sync Records']];
  for (const branch of snapshot?.branches ?? []) {
    rows.push([branch.code, branch.name, branch.activeMemberships, branch.activeSyncRecords]);
  }
  const escape = (v) => {
    let text = String(v ?? '');
    if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return '\uFEFF' + rows.map((row) => row.map(escape).join(',')).join('\r\n');
}
