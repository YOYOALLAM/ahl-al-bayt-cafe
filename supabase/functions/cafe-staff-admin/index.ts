import { createClient } from 'npm:@supabase/supabase-js@2';

const ALLOWED_ORIGIN = 'https://yoyoallam.github.io';
const SITE_URL = 'https://yoyoallam.github.io/ahl-al-bayt-cafe/?cafeInvite=1';
const corsHeaders = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};
function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' } });
}
function getKeyMap(name: string): Record<string, string> {
  const raw = Deno.env.get(name);
  if (!raw) return {};
  try { return JSON.parse(raw) as Record<string, string>; } catch { return {}; }
}
Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  if (origin && origin !== ALLOWED_ORIGIN) return json({ error: 'Origin not allowed' }, 403);
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const publishable = getKeyMap('SUPABASE_PUBLISHABLE_KEYS').default ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const secret = getKeyMap('SUPABASE_SECRET_KEYS').default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !publishable || !secret) return json({ error: 'Server authentication is not configured' }, 500);
    const authHeader = req.headers.get('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return json({ error: 'A signed-in owner session is required' }, 401);
    const callerClient = createClient(supabaseUrl, publishable, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: userData, error: userError } = await callerClient.auth.getUser(token);
    if (userError || !userData.user) return json({ error: 'Invalid or expired session' }, 401);
    const admin = createClient(supabaseUrl, secret, { auth: { autoRefreshToken: false, persistSession: false } });
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || body.action !== 'invite') return json({ error: 'Unsupported action' }, 400);
    const orgId = String(body.org_id ?? '');
    const employeeKey = String(body.employee_key ?? '').trim();
    const displayName = String(body.display_name ?? '').trim().slice(0, 100);
    const email = String(body.email ?? '').trim().toLowerCase();
    const role = String(body.role ?? '');
    const branchCode = String(body.branch_code ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orgId)) return json({ error: 'Invalid organization id' }, 400);
    if (!employeeKey || employeeKey.length > 120 || !/^[A-Za-z0-9_-]+$/.test(employeeKey)) return json({ error: 'Invalid employee key' }, 400);
    if (!displayName) return json({ error: 'Employee display name is required' }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return json({ error: 'Invalid employee email' }, 400);
    if (!['cashier', 'kitchen', 'delivery', 'manager'].includes(role)) return json({ error: 'Role is not allowed for staff invitations' }, 400);
    if (!['KAFR_EL_ARAB', 'EL_SHOROUK_2'].includes(branchCode)) return json({ error: 'Select one valid branch for this employee' }, 400);
    const { data: ownerMembership, error: ownerError } = await admin.from('cafe_memberships')
      .select('org_id,user_id,role,active,branch_code').eq('org_id', orgId).eq('user_id', userData.user.id).eq('role', 'owner').eq('active', true).maybeSingle();
    if (ownerError) return json({ error: 'Could not verify owner permissions' }, 500);
    if (!ownerMembership) return json({ error: 'Only the active cafe owner can invite staff' }, 403);
    const { data: mappedEmployee, error: mapError } = await admin.from('cafe_memberships')
      .select('user_id,display_name,role').eq('org_id', orgId).eq('employee_key', employeeKey).eq('branch_code', branchCode).maybeSingle();
    if (mapError) return json({ error: 'Could not verify employee mapping' }, 500);
    if (mappedEmployee) return json({ error: 'This local employee is already linked to a cloud account' }, 409);
    const { data: usersPage, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (listError) return json({ error: 'Could not inspect Auth users' }, 500);
    const existingUser = usersPage.users.find((u) => (u.email ?? '').toLowerCase() === email) ?? null;
    let targetUserId = existingUser?.id ?? '';
    let inviteSent = false;
    if (existingUser) {
      if (!existingUser.email_confirmed_at) return json({ error: 'This email already has an unconfirmed Auth account. Complete email verification before linking it to a staff record.' }, 409);
      const { data: existingMemberships, error: existingMembershipError } = await admin.from('cafe_memberships')
        .select('branch_code,employee_key,role').eq('org_id', orgId).eq('user_id', targetUserId);
      if (existingMembershipError) return json({ error: 'Could not verify existing account membership' }, 500);
      if (existingMemberships?.length) return json({ error: 'This email is already linked to a cafe membership. Do not reassign an existing staff identity.' }, 409);
    } else {
      const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: SITE_URL,
        data: { cafe_display_name: displayName, cafe_employee_key: employeeKey },
      });
      if (inviteError || !invited.user) return json({ error: inviteError?.message ?? 'Invitation was not created' }, 400);
      targetUserId = invited.user.id;
      inviteSent = true;
    }
    const { error: membershipError } = await admin.from('cafe_memberships').upsert({
      org_id: orgId, user_id: targetUserId, branch_code: branchCode, role, active: true,
      employee_key: employeeKey, display_name: displayName,
    }, { onConflict: 'org_id,user_id,branch_code' });
    if (membershipError) return json({ error: 'Auth identity exists, but the cafe membership could not be saved. Ask the owner to review the membership before retrying.', auth_user_created: inviteSent }, 500);
    return json({ ok: true, invite_sent: inviteSent, existing_auth_user: !inviteSent, employee_key: employeeKey, role, branch_code: branchCode, message: inviteSent ? 'Invitation email sent' : 'Existing Auth user linked to this staff record' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected server error';
    return json({ error: message }, 500);
  }
});