import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRANCH_CODES, REQUIRED_READINESS_GATES, getRoleCapabilities, canAccessBranch,
  authorizeGovernanceAction, evaluateBranchReadiness, transitionBranchState,
  createBranchDraft, redactSensitive, createGovernanceAuditEvent,
  assessScaleReadiness, buildGroupSnapshot, detectGovernanceRisks,
  mergePhase7LocalState, groupSummaryCsv,
} from '../src/phase7-enterprise-governance.mjs';
import { attachPhase7Preview } from '../src/phase7-pos-adapter.mjs';

const completeGates = Object.fromEntries(REQUIRED_READINESS_GATES.map((k) => [k, true]));
const branchA = { code: 'KAFR_EL_ARAB', name: 'كفر العرب' };
const branchB = { code: 'EL_SHOROUK_2', name: 'الشروق 2' };

test('approved branch registry contains only the two current branches', () => assert.deepEqual(BRANCH_CODES, ['KAFR_EL_ARAB', 'EL_SHOROUK_2']));
test('unknown role has no permissions', () => assert.deepEqual(getRoleCapabilities('unknown-role'), []));
test('owner capabilities include wildcard', () => assert.ok(getRoleCapabilities('owner').includes('*')));
test('inactive membership is denied', () => assert.equal(canAccessBranch({ role: 'owner', active: false }, branchA.code, 'view_branch_dashboard'), false));
test('owner may access registered branch', () => assert.equal(canAccessBranch({ role: 'owner', active: true }, branchA.code, 'anything'), true));
test('branch manager can access own dashboard', () => assert.equal(canAccessBranch({ role: 'branch_manager', branch_code: branchA.code }, branchA.code, 'view_branch_dashboard'), true));
test('branch manager audit access is restricted to assigned branch', () => { const membership = { role: 'branch_manager', branch_code: 'KAFR_EL_ARAB', active: true }; assert.equal(authorizeGovernanceAction(membership, 'KAFR_EL_ARAB', 'view_audit_log').allowed, true); assert.equal(authorizeGovernanceAction(membership, 'EL_SHOROUK_2', 'view_audit_log').allowed, false); });
test('support audit access is restricted to assigned branch', () => { const membership = { role: 'support', branch_code: 'KAFR_EL_ARAB', active: true }; assert.equal(authorizeGovernanceAction(membership, 'EL_SHOROUK_2', 'view_audit_log').allowed, false); });
test('branch manager cannot access other branch', () => assert.equal(canAccessBranch({ role: 'branch_manager', branch_code: branchA.code }, branchB.code, 'view_branch_dashboard'), false));
test('cashier can manage orders for assigned branch', () => assert.equal(canAccessBranch({ role: 'cashier', branch_code: branchA.code }, branchA.code, 'manage_branch_orders'), true));
test('cashier cannot manage staff', () => assert.equal(canAccessBranch({ role: 'cashier', branch_code: branchA.code }, branchA.code, 'manage_branch_staff'), false));
test('auditor can see finance reports at group level', () => assert.equal(authorizeGovernanceAction({ role: 'auditor' }, null, 'view_finance_reports').allowed, true));
test('non-owner cannot change tax rate', () => assert.equal(authorizeGovernanceAction({ role: 'org_admin' }, null, 'change_tax_rates').reason, 'owner_approval_required'));
test('owner can change tax rate', () => assert.equal(authorizeGovernanceAction({ role: 'owner' }, null, 'change_tax_rates').allowed, true));
test('unknown actions are denied by default', () => assert.equal(authorizeGovernanceAction({ role: 'owner' }, null, 'invented_action').allowed, false));
test('invalid branch code is denied', () => assert.equal(canAccessBranch({ role: 'owner' }, 'NEW_BRANCH', 'view_branch_dashboard'), false));
test('branch readiness score is 100 with all gates', () => assert.equal(evaluateBranchReadiness(branchA, completeGates).score, 100));
test('branch readiness is activation-ready with complete gates', () => assert.equal(evaluateBranchReadiness(branchA, completeGates).readyForActivation, true));
test('branch readiness identifies missing gates', () => assert.ok(evaluateBranchReadiness(branchA, {}).missing.includes('backup_restore_test')));
test('pilot readiness requires identity and critical pilot gates', () => {
  const gates = { brand_identity: true, branch_manager_assigned: true, staff_accounts_verified: true, pos_acceptance_test: true, security_review: true, staff_training_signed_off: true };
  assert.equal(evaluateBranchReadiness(branchA, gates).readyForPilot, true);
});
test('invalid branch identity blocks readiness', () => assert.equal(evaluateBranchReadiness({ code: 'UNKNOWN', name: 'فرع' }, completeGates).identityValid, false));
test('draft can transition to pilot when gates pass', () => assert.equal(transitionBranchState('draft', 'pilot', { readyForPilot: true }).allowed, true));
test('draft cannot transition directly to active', () => assert.equal(transitionBranchState('draft', 'active', { readyForActivation: true }).reason, 'transition_not_allowed'));
test('pilot cannot activate before all gates pass', () => assert.equal(transitionBranchState('pilot', 'active', {}).reason, 'activation_gates_incomplete'));
test('pilot can activate when all gates pass', () => assert.equal(transitionBranchState('pilot', 'active', { readyForActivation: true }).allowed, true));
test('active branch can be suspended', () => assert.equal(transitionBranchState('active', 'suspended').allowed, true));
test('suspended branch cannot activate directly', () => assert.equal(transitionBranchState('suspended', 'active', { readyForActivation: true }).allowed, false));
test('invalid transition state is rejected', () => assert.equal(transitionBranchState('broken', 'active').reason, 'invalid_state'));
test('branch draft rejects unsupported code', () => assert.equal(createBranchDraft({ code: 'BRANCH_3', name: 'فرع جديد', city: 'القاهرة', managerEmployeeKey: 'mgr1' }).valid, false));
test('branch draft requires city', () => assert.ok(createBranchDraft({ code: 'KAFR_EL_ARAB', name: 'فرع بديل', managerEmployeeKey: 'mgr1' }).errors.includes('branch_city_required')));
test('branch draft rejects duplicate code', () => assert.ok(createBranchDraft({ code: 'KAFR_EL_ARAB', name: 'فرع بديل', city: 'القاهرة', managerEmployeeKey: 'mgr1' }, [branchA]).errors.includes('branch_code_already_registered')));
test('valid registered-code draft is only a local draft', () => {
  const result = createBranchDraft({ code: 'EL_SHOROUK_2', name: 'فرع تجريبي', city: 'القاهرة', managerEmployeeKey: 'mgr2' });
  assert.equal(result.valid, true); assert.equal(result.draft.createdLocally, true); assert.equal(result.draft.requiresOwnerApproval, true);
});
test('sensitive keys are redacted recursively', () => assert.deepEqual(redactSensitive({ phone: '01000000000', nested: { token: 'x', qty: 2 } }), { phone: '[REDACTED]', nested: { token: '[REDACTED]', qty: 2 } }));
test('non-sensitive aggregates are retained', () => assert.deepEqual(redactSensitive({ total: 3, count: 4 }), { total: 3, count: 4 }));
test('audit event normalizes timestamp and redacts details', () => {
  const e = createGovernanceAuditEvent({ action: 'export_branch_summary', actorRole: 'owner', branchCode: branchA.code, details: { phone: 'private', count: 2 }, at: '2026-12-23T10:00:00Z' });
  assert.equal(e.at, '2026-12-23T10:00:00.000Z'); assert.equal(e.details.phone, '[REDACTED]'); assert.equal(e.details.count, 2);
});
test('audit event rejects missing action', () => assert.throws(() => createGovernanceAuditEvent({}), /action is required/));
test('audit event rejects unsupported branch', () => assert.throws(() => createGovernanceAuditEvent({ action: 'x', branchCode: 'X' }), /unsupported branch code/));
test('audit event rejects invalid timestamp', () => assert.throws(() => createGovernanceAuditEvent({ action: 'x', at: 'not-a-date' }), /invalid audit timestamp/));
test('scale readiness fails with missing operational controls', () => assert.equal(assessScaleReadiness({}).readyForExpansion, false));
test('scale readiness succeeds only when every expansion gate passes', () => {
  const r = assessScaleReadiness({ branchReadiness: [{ branchCode: 'KAFR_EL_ARAB', readyForActivation: true }, { branchCode: 'EL_SHOROUK_2', readyForActivation: true }], activeMemberships: 5, syncFreshnessHours: 2, backupRestoreVerified: true, securityReviewed: true });
  assert.equal(r.readyForExpansion, true); assert.equal(r.score, 100);
});
test('scale assessment flags stale synchronization', () => assert.ok(assessScaleReadiness({ branchReadiness: [{ branchCode: 'KAFR_EL_ARAB', readyForActivation: true }, { branchCode: 'EL_SHOROUK_2', readyForActivation: true }], activeMemberships: 2, syncFreshnessHours: 30, backupRestoreVerified: true, securityReviewed: true }).missing.includes('sync_freshness_under_24h')));
test('duplicate readiness rows cannot make an unready branch pass expansion', () => { const result = assessScaleReadiness({ branchReadiness: [{ branchCode: 'KAFR_EL_ARAB', readyForActivation: true }, { branchCode: 'KAFR_EL_ARAB', readyForActivation: true }, { branchCode: 'EL_SHOROUK_2', readyForActivation: false }], activeMemberships: 2, syncFreshnessHours: 2, backupRestoreVerified: true, securityReviewed: true }); assert.equal(result.readyForExpansion, false); assert.ok(result.missing.includes('all_registered_branches_activation_ready')); });
test('scale readiness requires two distinct approved branch codes', () => { const result = assessScaleReadiness({ branchReadiness: [{ branchCode: 'KAFR_EL_ARAB', readyForActivation: true }, { branchCode: 'KAFR_EL_ARAB', readyForActivation: true }], activeMemberships: 2, syncFreshnessHours: 2, backupRestoreVerified: true, securityReviewed: true }); assert.equal(result.readyForExpansion, false); assert.ok(result.missing.includes('at_least_two_registered_branches')); });
test('audit redaction covers personal identifiers and preserves prototype safety', () => { const input = JSON.parse('{"fullName":"Customer","name":"Customer","national_id":"123","__proto__":{"polluted":true}}'); const result = redactSensitive(input); assert.equal(result.fullName, '[REDACTED]'); assert.equal(result.name, '[REDACTED]'); assert.equal(result.national_id, '[REDACTED]'); assert.equal(Object.prototype.polluted, undefined); });
test('group CSV neutralizes formula-like branch labels', () => { const csv = groupSummaryCsv({ branches: [{ code: 'A', name: '=HYPERLINK(1)', activeMemberships: 1, activeSyncRecords: 1 }] }); assert.match(csv, /'=HYPERLINK/); });
test('group snapshot aggregates branch members and sync records', () => {
  const s = buildGroupSnapshot({ branches: [branchA, branchB], memberships: [{ branch_code: branchA.code, active: true }, { branch_code: branchB.code, active: false }], syncRecords: [{ branch_code: branchA.code, entity: 'inventory' }, { branch_code: branchA.code, entity: 'moves', deleted: true }] });
  assert.equal(s.branchCount, 2); assert.equal(s.activeMemberships, 1); assert.equal(s.activeSyncRecords, 1); assert.equal(s.branches[0].countsByEntity.inventory, 1);
});
test('group snapshot excludes deleted sync records', () => assert.equal(buildGroupSnapshot({ branches: [branchA], syncRecords: [{ branch_code: branchA.code, deleted: true }] }).activeSyncRecords, 0));
test('group snapshot does not include row-level PII', () => assert.equal(JSON.stringify(buildGroupSnapshot({ branches: [branchA], memberships: [{ branch_code: branchA.code, phone: 'private' }] })).includes('private'), false));
test('governance risk flags branches without managers', () => assert.ok(detectGovernanceRisks({ branches: [branchA], memberships: [], backupRestoreVerified: true, securityReviewed: true }).some((r) => r.code === 'branch_without_manager')));
test('governance risk flags missing backup restore', () => assert.ok(detectGovernanceRisks({ branches: [branchA], memberships: [{ branch_code: branchA.code, role: 'branch_manager' }] }).some((r) => r.code === 'backup_restore_unverified')));
test('governance risk flags security review gap', () => assert.ok(detectGovernanceRisks({ branches: [branchA], memberships: [{ branch_code: branchA.code, role: 'branch_manager' }], backupRestoreVerified: true }).some((r) => r.code === 'security_review_missing')));
test('governance risk reports stale sync branches', () => assert.ok(detectGovernanceRisks({ branches: [branchA], memberships: [{ branch_code: branchA.code, role: 'branch_manager' }], syncHealth: { staleBranches: [branchA.code] }, backupRestoreVerified: true, securityReviewed: true }).some((r) => r.code === 'stale_sync')));
test('state merge preserves existing unrelated POS keys', () => {
  const merged = mergePhase7LocalState({ invoices: [1], menu: { x: 1 }, enterpriseBranchDrafts: ['old'] }, { enterpriseBranchDrafts: ['new'] });
  assert.deepEqual(merged.invoices, [1]); assert.deepEqual(merged.menu, { x: 1 }); assert.deepEqual(merged.enterpriseBranchDrafts, ['new']);
});
test('state merge keeps old arrays when patch array omitted', () => assert.deepEqual(mergePhase7LocalState({ enterpriseBranchDrafts: ['a'] }, {}).enterpriseBranchDrafts, ['a']));
test('CSV has UTF-8 BOM and escapes quotes', () => {
  const csv = groupSummaryCsv({ branches: [{ code: 'A', name: 'Branch "One"', activeMemberships: 1, activeSyncRecords: 2 }] });
  assert.ok(csv.startsWith('\uFEFF')); assert.ok(csv.includes('"Branch ""One"""'));
});
test('CSV includes aggregate data only', () => assert.equal(groupSummaryCsv({ branches: [{ code: 'A', name: 'A', activeMemberships: 1, activeSyncRecords: 2 }] }).includes('phone'), false));
test('adapter retains all pre-existing POS state keys', () => {
  const s = attachPhase7Preview({ invoices: [1], shifts: [2], custom: 'keep' }, { branches: [{ ...branchA, readinessGates: completeGates }] });
  assert.deepEqual(s.invoices, [1]); assert.deepEqual(s.shifts, [2]); assert.equal(s.custom, 'keep');
});
test('adapter produces branch readiness and summary', () => {
  const s = attachPhase7Preview({}, { branches: [{ ...branchA, readinessGates: completeGates }], memberships: [], syncRecords: [] });
  assert.equal(s.enterpriseReadiness.KAFR_EL_ARAB.readyForActivation, true); assert.equal(s.enterpriseGroupSnapshot.branchCount, 1);
});
test('adapter stores preview arrays rather than overwriting arbitrary fields', () => {
  const s = attachPhase7Preview({ analytics: { ok: true } }, { auditEvents: [{ action: 'test' }] });
  assert.equal(s.analytics.ok, true); assert.equal(s.governanceAuditPreview.length, 1);
});
