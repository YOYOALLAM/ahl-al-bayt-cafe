/**
 * AHL AL-BAYT CAFE — unified management modules (local/staging integration).
 * Read-only analytics + local state adapters. No network, storage, Supabase writes,
 * campaign sending, employee provisioning, or production settings changes.
 */
import {
  extendPhase5State,
  updateCustomerConsent,
  openCustomerQualityCase,
  updateCustomerQualityCase,
  createConsentFilteredCampaign,
  createCustomerReviewDraft,
} from '../modules/phase5/src/phase5-pos-adapter.mjs';
import {
  getConsentState,
  customerMetrics,
  segmentCustomer,
} from '../modules/phase5/src/phase5-customer-quality.mjs';
import {
  buildPhase6FromPosState,
  buildPhase6FromSyncRecords,
  askPhase6Assistant,
  exportPhase6Csv,
} from '../modules/phase6/src/phase6-adapter.mjs';
import {
  attachPhase7Preview,
} from '../modules/phase7/src/phase7-pos-adapter.mjs';
import {
  assessScaleReadiness,
  detectGovernanceRisks,
  groupSummaryCsv,
} from '../modules/phase7/src/phase7-enterprise-governance.mjs';

const asArray = (value) => Array.isArray(value) ? value : [];

function customerOverview(state, now = new Date()) {
  const counts = {
    total: state.customers.length,
    verifiedOptIn: 0,
    withdrawn: 0,
    legacyReconfirmationRequired: 0,
    notOptedIn: 0,
    segments: { prospect: 0, new_customer: 0, returning: 0, vip: 0, lapsed: 0 },
  };
  for (const customer of state.customers) {
    const consent = getConsentState(customer);
    if (consent === 'verified_opt_in') counts.verifiedOptIn += 1;
    else if (consent === 'withdrawn') counts.withdrawn += 1;
    else if (consent === 'legacy_reconfirmation_required') counts.legacyReconfirmationRequired += 1;
    else counts.notOptedIn += 1;
    const metrics = customerMetrics(customer, state.invoices, now);
    const segment = segmentCustomer(customer, metrics);
    counts.segments[segment] = (counts.segments[segment] || 0) + 1;
  }
  return counts;
}

/**
 * Builds one manager workspace snapshot from current POS state and already-authorized
 * governance inputs. The input state is not mutated. All outputs are summaries/models.
 */
export function buildManagementWorkspace(posState = {}, governance = {}, options = {}) {
  const state = extendPhase5State(posState);
  const analytics = buildPhase6FromPosState(state, options.analytics || {});
  const enterpriseState = attachPhase7Preview(state, governance);
  const branches = asArray(governance.branches);
  const memberships = asArray(governance.memberships);
  const syncRecords = asArray(governance.syncRecords);
  const readinessRows = Object.values(enterpriseState.enterpriseReadiness || {});
  const risks = detectGovernanceRisks({
    branches,
    memberships,
    syncHealth: governance.syncHealth || {},
    backupRestoreVerified: governance.backupRestoreVerified === true,
    securityReviewed: governance.securityReviewed === true,
  });
  const scaleReadiness = assessScaleReadiness({
    branchReadiness: readinessRows,
    activeMemberships: memberships.filter((m) => m && m.active !== false).length,
    syncFreshnessHours: Number.isFinite(governance.syncFreshnessHours) ? governance.syncFreshnessHours : null,
    backupRestoreVerified: governance.backupRestoreVerified === true,
    securityReviewed: governance.securityReviewed === true,
  });

  return {
    generatedAt: new Date().toISOString(),
    dataScope: 'local_staging_snapshot_no_production_write',
    // Never echo the raw POS state from a manager summary: it contains customer/staff PII.
    stateSummary: {
      customerCount: state.customers.length,
      consentEventCount: state.marketingConsentEvents.length,
      qualityCaseCount: state.customerQualityCases.length,
      campaignDraftCount: state.marketingCampaignDrafts.length,
      branchDraftCount: enterpriseState.enterpriseBranchDrafts.length,
      governanceAuditPreviewCount: enterpriseState.governanceAuditPreview.length,
    },
    customers: customerOverview(state, options.now || new Date()),
    campaigns: {
      drafts: state.marketingCampaignDrafts.length,
      sendingEnabled: false,
    },
    quality: {
      openCases: state.customerQualityCases.filter((x) => !['resolved', 'closed'].includes(x.status)).length,
      totalCases: state.customerQualityCases.length,
    },
    analytics,
    enterprise: {
      groupSnapshot: enterpriseState.enterpriseGroupSnapshot,
      branchReadiness: enterpriseState.enterpriseReadiness,
      scaleReadiness,
      risks,
      branchCount: branches.length,
      activeMemberships: memberships.filter((m) => m && m.active !== false).length,
      activeSyncRecords: syncRecords.filter((r) => r && r.deleted !== true).length,
    },
  };
}

export function buildManagementWorkspaceFromSync(syncRows = [], governance = {}, options = {}) {
  const analytics = buildPhase6FromSyncRecords(syncRows, options.analytics || {});
  const branches = asArray(governance.branches);
  const memberships = asArray(governance.memberships);
  const syncRecords = asArray(governance.syncRecords).length ? governance.syncRecords : syncRows;
  const enterpriseState = attachPhase7Preview({}, { ...governance, syncRecords });
  const readinessRows = Object.values(enterpriseState.enterpriseReadiness || {});
  const risks = detectGovernanceRisks({
    branches,
    memberships,
    syncHealth: governance.syncHealth || {},
    backupRestoreVerified: governance.backupRestoreVerified === true,
    securityReviewed: governance.securityReviewed === true,
  });
  const scaleReadiness = assessScaleReadiness({
    branchReadiness: readinessRows,
    activeMemberships: memberships.filter((m) => m && m.active !== false).length,
    syncFreshnessHours: Number.isFinite(governance.syncFreshnessHours) ? governance.syncFreshnessHours : null,
    backupRestoreVerified: governance.backupRestoreVerified === true,
    securityReviewed: governance.securityReviewed === true,
  });
  return {
    generatedAt: new Date().toISOString(),
    dataScope: 'authorized_sync_rows_read_only_no_customer_or_employee_details_in_analytics',
    analytics,
    enterprise: {
      groupSnapshot: enterpriseState.enterpriseGroupSnapshot,
      branchReadiness: enterpriseState.enterpriseReadiness,
      scaleReadiness,
      risks,
      branchCount: branches.length,
      activeMemberships: memberships.filter((m) => m && m.active !== false).length,
      activeSyncRecords: syncRecords.filter((r) => r && r.deleted !== true).length,
    },
  };
}

export {
  extendPhase5State,
  updateCustomerConsent,
  openCustomerQualityCase,
  updateCustomerQualityCase,
  createConsentFilteredCampaign,
  createCustomerReviewDraft,
  buildPhase6FromPosState,
  buildPhase6FromSyncRecords,
  askPhase6Assistant,
  exportPhase6Csv,
  groupSummaryCsv,
};
