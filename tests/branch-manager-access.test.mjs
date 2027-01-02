import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const [pos, staff, migration, followUpMigration, globalScopeMigration] = await Promise.all([
  readFile(new URL('../pos.html', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/functions/cafe-staff-admin/index.ts', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/migrations/20270101202201_enable_branch_manager_scoped_access.sql', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/migrations/20270101202633_preserve_staff_sync_permissions_and_scope_managers.sql', import.meta.url), 'utf8'),
  readFile(new URL('../supabase/migrations/20270101205248_scope_global_sync_reads_by_role.sql', import.meta.url), 'utf8'),
]);

test('branch manager is a real local role with branch-only navigation', () => {
  assert.match(pos, /const staffRoles=\['cashier','kitchen','delivery','manager'\]/);
  assert.match(pos, /ROLE_PAGES\.manager=pageRoles\.manager/);
  assert.ok(pos.includes("ROLE_PAGES.manager=(ROLE_PAGES.manager||[]).filter(id=>id!=='management')"), 'later modules must not delete the branch manager role');
  assert.match(pos, /ROLE_NAMES\.manager='مدير الفرع'/);
  assert.match(pos, /window\.authCanManageBranch=function\(targetBranch\)/);
  assert.match(pos, /currentUser\.role==='manager'&&!!targetBranch&&targetBranch===currentUser\.branch/);
  assert.match(pos, /!\['branches','users','customers','suppliers','coupons','qrmenu','cloud','settings'\]\.includes\(id\)/);
});

test('branch managers can use the deep advisor only within their assigned branch', () => {
  assert.match(pos, /advisorBranchScope/);
  assert.match(pos, /'shiftHistoryFilter','reservationBranchFilter','advisorBranchScope'/);
  assert.ok(pos.includes("if(currentUser?.role==='manager')return currentUser.branch"));
  assert.ok(pos.includes("buildPhase6FromPosState(state,options)"));
});

test('database GLOBAL sync reads are role-scoped and managers have no GLOBAL access', () => {
  assert.ok(globalScopeMigration.includes("m.role = 'owner'"));
  assert.ok(globalScopeMigration.includes("m.role = 'cashier'"));
  assert.ok(globalScopeMigration.includes("m.role = 'kitchen'"));
  assert.ok(globalScopeMigration.includes("WHEN 'manager' THEN") && globalScopeMigration.includes("m.branch_code = p_branch_code"));
  assert.ok(pos.includes('manager:new Set(),'), 'front-end manager global read allowlist must remain empty');
});

test('branch managers cannot sync GLOBAL records or another branch', () => {
  assert.match(pos, /m\.role==='manager'\?\(scope!=='GLOBAL'&&m\.branch_code===scope\)/);
  assert.match(pos, /const MANAGER_BRANCH_ENTITIES=new Set\(/);
  assert.match(pos, /if\(m\.role==='manager'\)return MANAGER_BRANCH_ENTITIES\.has\(entity\)/);
  assert.match(pos, /currentUser\?\.role!=='manager'\|\|x\.branch===currentUser\.branch/);
  assert.match(migration, /m\.branch_code = p_branch_code/);
  assert.match(migration, /p_branch_code IN \('KAFR_EL_ARAB','EL_SHOROUK_2'\)/);
  assert.match(migration, /p_entity = ANY\(ARRAY\[/);
  assert.doesNotMatch(migration, /WHEN m\.role = 'manager' THEN[\s\S]{0,300}p_branch_code = 'GLOBAL'/);
});

test('only the owner can invite or administer branch manager memberships', () => {
  assert.match(staff, /\['cashier', 'kitchen', 'delivery', 'manager'\]\.includes\(role\)/);
  assert.match(staff, /Only the active cafe owner can invite staff/);
  assert.match(migration, /private\.cafe_has_access\(org_id, 'GLOBAL', true\)/);
  assert.match(migration, /role = ANY\(ARRAY\['cashier','kitchen','delivery','manager'\]::text\[\]\)/);
});

test('branch managers are kept out of owner-only inventory transfers and global admin modules', () => {
  assert.match(pos, /function transferStock\(id\)\{\s*if\(!currentUser\?\.isSystemOwner\|\|currentUser\.role!==\'owner\'\)/);
  assert.match(pos, /if\(!authCanManageBranch\(x\.branch\)\)return toast\('لا تملك صلاحية تعديل مخزون هذا الفرع/);
  assert.match(pos, /currentUser\?\.role==='manager'\?currentUser\.branch/);
  assert.match(pos, /ROLE_NAMES\.manager='مدير الفرع'/);
});

test('all inline POS scripts parse successfully without executing browser code', () => {
  const scripts = [...pos.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((match) => !/\bsrc\s*=/.test(match[1]) && match[2].trim());
  assert.ok(scripts.length > 10, 'POS must retain its modular inline script set');
  assert.ok(scripts.some((match) => match[1].includes('ahl-online-orders-kitchen-bridge')), 'online orders bridge must be a separate script');
  assert.ok(pos.includes('render();<\\/script></body></html>`;'), 'generated public menu must close its document and template');
  scripts.forEach((match, index) => {
    let syntaxError = null;
    try { new vm.Script(match[2], { filename: `pos-inline-${index + 1}.js` }); }
    catch (error) { syntaxError = error; }
    assert.equal(syntaxError, null, syntaxError?.stack || `inline POS script ${index + 1} must parse`);
  });
});
