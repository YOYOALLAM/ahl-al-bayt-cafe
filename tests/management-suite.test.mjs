import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildManagementWorkspace,
  buildManagementWorkspaceFromSync,
  updateCustomerConsent,
  createConsentFilteredCampaign,
} from '../src/management-suite.mjs';
import { REQUIRED_READINESS_GATES } from '../modules/phase7/src/phase7-enterprise-governance.mjs';

const NOW = '2026-12-23T10:00:00.000Z';
const makeCustomer = () => ({
  id: 'CUS-1', name: 'عميل تجريبي', phone: '01012345678', branch: 'KAFR_EL_ARAB',
  marketingOptIn: false, preferredContact: 'WhatsApp', createdAt: NOW,
});
const goodBranches = [
  { code: 'KAFR_EL_ARAB', name: 'كفر العرب', readinessGates: Object.fromEntries(REQUIRED_READINESS_GATES.map(k => [k, true])) },
  { code: 'EL_SHOROUK_2', name: 'الشروق 2', readinessGates: Object.fromEntries(REQUIRED_READINESS_GATES.map(k => [k, true])) },
];
const memberships = [
  { role: 'owner', branch_code: 'KAFR_EL_ARAB', active: true },
  { role: 'branch_manager', branch_code: 'EL_SHOROUK_2', active: true },
];

test('combined workspace keeps existing POS keys and does not mutate input arrays', () => {
  const customers = [makeCustomer()];
  const invoices = [{ id: 'INV-1', branch: 'KAFR_EL_ARAB', createdAt: NOW, subtotal: 80, total: 90, paid: true, items: [{ name: 'قهوة', qty: 2, price: 40 }] }];
  const state = { customers, invoices, inventory: [{ id: 'stock-1', branch: 'KAFR_EL_ARAB', name: 'بن', qty: 1, min: 2 }], legacyKey: 'preserved' };
  const workspace = buildManagementWorkspace(state, {
    branches: goodBranches, memberships,
    syncRecords: [{ branch_code: 'KAFR_EL_ARAB', entity: 'invoices', deleted: false }],
    syncFreshnessHours: 1, backupRestoreVerified: true, securityReviewed: true,
  }, { now: NOW });
  assert.equal(state.legacyKey, 'preserved');
  assert.equal(state.customers.length, 1);
  assert.equal(state.customers[0].marketingOptIn, false);
  assert.equal(workspace.customers.total, 1);
  assert.equal(workspace.analytics.kpis.invoices, 1);
  assert.equal(workspace.enterprise.groupSnapshot.branchCount, 2);
  assert.equal(workspace.enterprise.scaleReadiness.readyForExpansion, true);
  const output = JSON.stringify(workspace);
  assert.equal(output.includes('01012345678'), false);
  assert.equal(output.includes('عميل تجريبي'), false);
  assert.equal(output.includes('legacyKey'), false);
});

test('consent update returns a new array and leaves caller state untouched', () => {
  const originalCustomer = makeCustomer();
  const originalArray = [originalCustomer];
  const result = updateCustomerConsent({ customers: originalArray }, '01012345678', true, { actor: 'Owner', source: 'website', at: NOW, eventId: 'CONSENT-1' });
  assert.equal(originalArray[0].marketingOptIn, false);
  assert.equal(result.customers[0].marketingOptIn, true);
  assert.notEqual(result.customers, originalArray);
  assert.equal(result.marketingConsentEvents.length, 1);
});

test('campaign integration stays draft-only and does not send', () => {
  const customer = makeCustomer();
  const optedIn = updateCustomerConsent({ customers: [customer] }, customer.phone, true, { actor: 'Owner', source: 'website', at: NOW, eventId: 'CONSENT-2' });
  const result = createConsentFilteredCampaign(optedIn, {
    id: 'CAMPAIGN-1', name: 'عرض تجريبي', channel: 'WhatsApp', segment: 'all',
    message: 'رسالة تجريبية', createdBy: 'Owner', createdAt: NOW,
  });
  assert.equal(result.campaign.status, 'draft_only');
  assert.equal(result.campaign.recipientCount, 1);
  assert.equal(result.campaign.sentAt, null);
  assert.equal(result.state.marketingCampaignDrafts.length, 1);
});

test('sync workspace builds privacy-minimized analytics from authorized rows', () => {
  const syncRows = [{
    branch_code: 'KAFR_EL_ARAB', entity: 'invoices', deleted: false,
    payload: { id: 'I-1', branch: 'KAFR_EL_ARAB', createdAt: NOW, subtotal: 50, total: 55, paid: true, customer: 'PERSONAL NAME', phone: '01012345678', deliveryAddress: 'PRIVATE ADDRESS', items: [{ name: 'شاي', qty: 1, price: 50 }] },
  }];
  const workspace = buildManagementWorkspaceFromSync(syncRows, {
    branches: goodBranches, memberships, syncRecords: syncRows,
    syncFreshnessHours: 2, backupRestoreVerified: true, securityReviewed: true,
  });
  const serialized = JSON.stringify(workspace.analytics);
  assert.equal(workspace.analytics.kpis.invoices, 1);
  assert.equal(serialized.includes('PERSONAL NAME'), false);
  assert.equal(serialized.includes('01012345678'), false);
  assert.equal(serialized.includes('PRIVATE ADDRESS'), false);
});

test('workspace fails closed when expansion evidence is incomplete', () => {
  const workspace = buildManagementWorkspace({}, {
    branches: goodBranches.map(b => ({ ...b, readinessGates: {} })),
    memberships, syncRecords: [], syncFreshnessHours: null,
    backupRestoreVerified: false, securityReviewed: false,
  });
  assert.equal(workspace.enterprise.scaleReadiness.readyForExpansion, false);
  assert.ok(workspace.enterprise.risks.some(x => x.code === 'backup_restore_unverified'));
});
