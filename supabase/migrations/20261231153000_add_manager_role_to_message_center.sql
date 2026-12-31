-- Adds branch-scoped manager access to existing owner/employee message threads.

-- The trigger and RLS policies continue to require active membership and exact employee identity.

ALTER TABLE public.cafe_manager_messages DROP CONSTRAINT IF EXISTS cafe_manager_messages_sender_role_check;

ALTER TABLE public.cafe_manager_messages ADD CONSTRAINT cafe_manager_messages_sender_role_check CHECK (sender_role = ANY (ARRAY['owner'::text, 'manager'::text, 'cashier'::text, 'kitchen'::text, 'delivery'::text]));

CREATE OR REPLACE FUNCTION private.cafe_is_active_message_target(p_org_id uuid, p_branch_code text, p_employee_key text, p_employee_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select (select auth.uid()) is not null
    and exists (
      select 1 from public.cafe_memberships owner_m
      where owner_m.org_id = p_org_id
        and owner_m.user_id = (select auth.uid())
        and owner_m.active = true
        and owner_m.role = 'owner'
        and owner_m.branch_code = '*'
        and owner_m.employee_key is null
    )
    and exists (
      select 1 from public.cafe_memberships employee_m
      where employee_m.org_id = p_org_id
        and employee_m.branch_code = p_branch_code
        and employee_m.employee_key = p_employee_key
        and employee_m.display_name = p_employee_name
        and employee_m.active = true
        and employee_m.role in ('cashier','kitchen','delivery','manager')
    );
$function$
;

CREATE OR REPLACE FUNCTION private.guard_cafe_manager_message_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_role text;
  v_employee_key text;
  v_branch_code text;
  v_display_name text;
  v_uid uuid := (select auth.uid());
  v_owner_changed boolean;
  v_employee_changed boolean;
begin
  if tg_op = 'INSERT' then
    if new.read_by_owner_at is not null or new.read_by_employee_at is not null then
      raise exception 'Messages must be inserted with empty read receipts';
    end if;
    if new.sender_user_id is distinct from v_uid then
      raise exception 'A user may only insert messages under their own authenticated identity';
    end if;
    select m.role, m.employee_key, m.branch_code, m.display_name into v_role, v_employee_key, v_branch_code, v_display_name
    from public.cafe_memberships m
    where m.org_id = new.org_id and m.user_id = v_uid and m.active = true
      and (m.role = 'owner' or (m.role in ('cashier','kitchen','delivery','manager') and m.employee_key = new.employee_key and m.branch_code = new.branch_code))
    order by case m.role when 'owner' then 0 else 1 end limit 1;
    if v_role is null or new.sender_role is distinct from v_role then
      raise exception 'Message sender is not authorized by an active cafe membership';
    end if;
    if v_role = 'owner' then
      if v_branch_code <> '*' or new.sender_role <> 'owner' then
        raise exception 'Only the E.S.A owner membership may send owner replies';
      end if;
      if new.branch_code not in ('KAFR_EL_ARAB','EL_SHOROUK_2')
         or nullif(btrim(new.employee_key),'') is null
         or not private.cafe_is_active_message_target(new.org_id,new.branch_code,new.employee_key,new.employee_name) then
        raise exception 'Owner replies must target an active employee membership in the selected branch';
      end if;
    else
      if new.sender_name is distinct from v_display_name
         or new.employee_name is distinct from v_display_name then
        raise exception 'Employee sender and thread names must match the active membership';
      end if;
    end if;
    new.created_at := pg_catalog.clock_timestamp();
    return new;
  end if;

  if new.id is distinct from old.id or new.org_id is distinct from old.org_id
     or new.branch_code is distinct from old.branch_code or new.thread_id is distinct from old.thread_id
     or new.employee_key is distinct from old.employee_key or new.employee_name is distinct from old.employee_name
     or new.subject is distinct from old.subject or new.category is distinct from old.category
     or new.sender_user_id is distinct from old.sender_user_id or new.sender_role is distinct from old.sender_role
     or new.sender_name is distinct from old.sender_name or new.body is distinct from old.body
     or new.created_at is distinct from old.created_at then
    raise exception 'Message content and identity are immutable; only read receipts may change';
  end if;

  v_owner_changed := new.read_by_owner_at is distinct from old.read_by_owner_at;
  v_employee_changed := new.read_by_employee_at is distinct from old.read_by_employee_at;
  if v_owner_changed = v_employee_changed then
    raise exception 'An update must change exactly one authorized read receipt';
  end if;

  select m.role, m.employee_key, m.branch_code into v_role, v_employee_key, v_branch_code
  from public.cafe_memberships m
  where m.org_id = old.org_id and m.user_id = v_uid and m.active = true
  order by case m.role when 'owner' then 0 else 1 end limit 1;
  if v_role is null then raise exception 'No active cafe membership for read receipt'; end if;

  if v_owner_changed then
    if v_role <> 'owner' or v_branch_code <> '*' or old.sender_role = 'owner'
       or old.read_by_owner_at is not null or new.read_by_owner_at is null
       or new.read_by_employee_at is distinct from old.read_by_employee_at then
      raise exception 'Only the owner may mark an employee message as read';
    end if;
    new.read_by_owner_at := pg_catalog.clock_timestamp();
  else
    if v_role not in ('cashier','kitchen','delivery','manager') or v_employee_key is distinct from old.employee_key
       or v_branch_code is distinct from old.branch_code or old.sender_role <> 'owner'
       or old.read_by_employee_at is not null or new.read_by_employee_at is null
       or new.read_by_owner_at is distinct from old.read_by_owner_at then
      raise exception 'Only the recipient employee may mark an owner reply as read';
    end if;
    new.read_by_employee_at := pg_catalog.clock_timestamp();
  end if;
  return new;
end;
$function$
;

DROP POLICY IF EXISTS "cafe message sender may insert own message" ON public.cafe_manager_messages;
CREATE POLICY "cafe message sender may insert own message" ON public.cafe_manager_messages AS PERMISSIVE FOR INSERT TO authenticated
WITH CHECK ((sender_user_id = ( SELECT auth.uid() AS uid)) AND (read_by_owner_at IS NULL) AND (read_by_employee_at IS NULL) AND ((length(btrim(body)) >= 1) AND (length(btrim(body)) <= 2000)) AND (EXISTS ( SELECT 1
   FROM cafe_memberships m
  WHERE ((m.org_id = cafe_manager_messages.org_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.active = true) AND (((m.role = 'owner'::text) AND (m.branch_code = '*'::text) AND (m.employee_key IS NULL) AND (cafe_manager_messages.sender_role = 'owner'::text)) OR ((m.role = ANY (ARRAY['cashier'::text, 'kitchen'::text, 'delivery'::text, 'manager'::text])) AND (cafe_manager_messages.sender_role = m.role) AND (m.employee_key = cafe_manager_messages.employee_key) AND (m.display_name = cafe_manager_messages.employee_name) AND (cafe_manager_messages.sender_name = m.display_name) AND (m.branch_code = cafe_manager_messages.branch_code)))))));

DROP POLICY IF EXISTS "cafe messages visible to owner or employee" ON public.cafe_manager_messages;
CREATE POLICY "cafe messages visible to owner or employee" ON public.cafe_manager_messages AS PERMISSIVE FOR SELECT TO authenticated
USING (EXISTS ( SELECT 1
   FROM cafe_memberships m
  WHERE ((m.org_id = cafe_manager_messages.org_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.active = true) AND (((m.role = 'owner'::text) AND (m.branch_code = '*'::text) AND (m.employee_key IS NULL)) OR ((m.role = ANY (ARRAY['cashier'::text, 'kitchen'::text, 'delivery'::text, 'manager'::text])) AND (m.employee_key = cafe_manager_messages.employee_key) AND (m.display_name = cafe_manager_messages.employee_name) AND ((cafe_manager_messages.sender_role = 'owner'::text) OR (cafe_manager_messages.sender_name = m.display_name)) AND (m.branch_code = cafe_manager_messages.branch_code))))));

DROP POLICY IF EXISTS "message recipient marks read receipt" ON public.cafe_manager_messages;
CREATE POLICY "message recipient marks read receipt" ON public.cafe_manager_messages AS PERMISSIVE FOR UPDATE TO authenticated
USING (EXISTS ( SELECT 1
   FROM cafe_memberships m
  WHERE ((m.org_id = cafe_manager_messages.org_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.active = true) AND (((m.role = 'owner'::text) AND (m.branch_code = '*'::text) AND (m.employee_key IS NULL) AND (cafe_manager_messages.sender_role <> 'owner'::text) AND (cafe_manager_messages.read_by_owner_at IS NULL)) OR ((m.role = ANY (ARRAY['cashier'::text, 'kitchen'::text, 'delivery'::text, 'manager'::text])) AND (m.employee_key = cafe_manager_messages.employee_key) AND (m.branch_code = cafe_manager_messages.branch_code) AND (cafe_manager_messages.sender_role = 'owner'::text) AND (cafe_manager_messages.read_by_employee_at IS NULL))))))
WITH CHECK (EXISTS ( SELECT 1
   FROM cafe_memberships m
  WHERE ((m.org_id = cafe_manager_messages.org_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.active = true) AND (((m.role = 'owner'::text) AND (m.branch_code = '*'::text) AND (m.employee_key IS NULL) AND (cafe_manager_messages.sender_role <> 'owner'::text) AND (cafe_manager_messages.read_by_owner_at IS NOT NULL)) OR ((m.role = ANY (ARRAY['cashier'::text, 'kitchen'::text, 'delivery'::text, 'manager'::text])) AND (m.employee_key = cafe_manager_messages.employee_key) AND (m.branch_code = cafe_manager_messages.branch_code) AND (cafe_manager_messages.sender_role = 'owner'::text) AND (cafe_manager_messages.read_by_employee_at IS NOT NULL))))));