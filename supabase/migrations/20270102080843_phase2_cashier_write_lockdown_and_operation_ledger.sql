-- Phase 2: protect role-scoped writes and persist idempotent operation keys.
create table if not exists private.cafe_operations_commits (
  org_id uuid not null references public.cafe_organizations(id) on delete cascade,
  branch_code text not null,
  action_key text not null,
  action_type text not null,
  payload_hash text not null,
  committed_by uuid not null,
  committed_at timestamptz not null default clock_timestamp(),
  constraint cafe_operations_commits_pkey primary key (org_id,branch_code,action_key),
  constraint cafe_operations_commits_branch_code_check check (branch_code in ('KAFR_EL_ARAB','EL_SHOROUK_2')),
  constraint cafe_operations_commits_action_key_check check (length(btrim(action_key)) between 8 and 240),
  constraint cafe_operations_commits_action_type_check check (action_type = any (array['stock_adjustment','purchase_receipt','supplier_payment']::text[]))
);
alter table private.cafe_operations_commits enable row level security;
revoke all on table private.cafe_operations_commits from public,anon,authenticated;
CREATE OR REPLACE FUNCTION private.cafe_sync_allowed(p_org_id uuid, p_branch_code text, p_entity text, p_payload jsonb, p_write boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.cafe_memberships m
    where m.org_id = p_org_id
      and m.user_id = (select auth.uid())
      and m.active = true
      and (p_branch_code = 'GLOBAL' or m.branch_code = '*' or m.branch_code = p_branch_code)
      and (
        (
          p_branch_code = 'GLOBAL'
          and (
            (m.role='owner' and ((not p_write and p_entity=any(array['menu','settings','customers','suppliers','coupons','offers','priceHistory']::text[])) or p_write))
            or (m.role='cashier' and not p_write and p_entity=any(array['menu','customers','coupons','offers']::text[]))
            or (m.role='kitchen' and not p_write and p_entity='menu')
          )
        )
        or (
          p_branch_code <> 'GLOBAL'
          and case m.role
            when 'owner' then true
            when 'manager' then
              p_branch_code in ('KAFR_EL_ARAB','EL_SHOROUK_2','EL_SHOUROUK_2')
              and m.branch_code=p_branch_code
              and case when p_write then
                p_entity=any(array[
                  'heldOrders','employees','shifts','expenses','payroll','cafeTables',
                  'loyaltyLedger','cashMovements','cashHandovers','attendance',
                  'maintenanceTickets','deliveryZones','deliveryCollections',
                  'reservations','auditLogs','notifications'
                ]::text[])
              else
                p_entity=any(array[
                  'invoices','heldOrders','inventory','moves','recipes','employees','shifts',
                  'expenses','payroll','cafeTables','loyaltyLedger','cashMovements',
                  'cashHandovers','attendance','maintenanceTickets','deliveryZones',
                  'deliveryCollections','reservations','auditLogs','notifications'
                ]::text[])
              end
            when 'cashier' then
              case when p_write then
                (
                  p_entity=any(array['heldOrders','cafeTables']::text[])
                  or (p_entity='attendance' and p_payload->>'employeeId'=m.employee_key)
                  or (p_entity='cashHandovers' and p_payload->>'toEmployeeId'=m.employee_key and p_payload->>'status'='received')
                )
              else
                p_entity=any(array[
                  'heldOrders','invoices','inventory','moves','shifts','cafeTables',
                  'loyaltyLedger','attendance','cashHandovers','reservations','offers','notifications'
                ]::text[])
              end
            when 'kitchen' then
              p_entity=any(array['invoices','heldOrders']::text[])
              or (p_entity='attendance' and p_payload->>'employeeId'=m.employee_key)
            when 'delivery' then
              (
                (p_entity='invoices' and (coalesce(p_payload->>'deliveryDriverId','')='' or p_payload->>'deliveryDriverId'=m.employee_key))
                or (p_entity='deliveryZones' and not p_write)
                or (p_entity='deliveryCollections' and p_payload->>'driverId'=m.employee_key)
                or (p_entity='attendance' and p_payload->>'employeeId'=m.employee_key)
              )
            else false
          end
        )
      )
      and (not p_write or p_branch_code<>'GLOBAL' or m.role='owner')
  );
$function$

revoke all on function private.cafe_sync_allowed(uuid,text,text,jsonb,boolean) from public,anon;
grant execute on function private.cafe_sync_allowed(uuid,text,text,jsonb,boolean) to authenticated;
