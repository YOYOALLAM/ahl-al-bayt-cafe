import { mergePhase7LocalState, buildGroupSnapshot, evaluateBranchReadiness } from './phase7-enterprise-governance.mjs';

/** Adds Phase 7 preview state without replacing any existing POS keys. */
export function attachPhase7Preview(existingPosState, input = {}) {
  const branches = Array.isArray(input.branches) ? input.branches : [];
  const readiness = Object.fromEntries(branches.map((branch) => [
    branch.code,
    evaluateBranchReadiness(branch, branch.readinessGates ?? {}),
  ]));
  const groupSnapshot = buildGroupSnapshot({
    branches,
    memberships: input.memberships ?? [],
    syncRecords: input.syncRecords ?? [],
  });
  const merged = mergePhase7LocalState(existingPosState, {
    enterpriseReadiness: readiness,
    enterpriseBranchDrafts: input.branchDrafts ?? [],
    governanceAuditPreview: input.auditEvents ?? [],
  });
  return { ...merged, enterpriseGroupSnapshot: groupSnapshot };
}
