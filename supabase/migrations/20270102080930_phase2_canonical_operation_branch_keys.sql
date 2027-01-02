-- Phase 2: canonical branch keys for idempotent operational commits.
alter table private.cafe_operations_commits drop constraint if exists cafe_operations_commits_branch_code_check;
alter table private.cafe_operations_commits add constraint cafe_operations_commits_branch_code_check check (branch_code in ('KAFR_EL_ARAB','EL_SHOROUK_2'));
