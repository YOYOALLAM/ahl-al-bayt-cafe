-- Branch managers can operate only branch-scoped operational records.
-- They cannot read or write GLOBAL menu, settings, customers, suppliers, coupons, or price history.
CREATE OR REPLACE FUNCTION private.cafe_sync_allowed(
  p_org_id uuid,
  p_branch_code text,
  p_entity text,
  p_payload jsonb,
  p_write boolean DEFAULT false
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.cafe_memberships m
    WHERE m.org_id = p_org_id
      AND m.user_id = (SELECT auth.uid())
      AND m.active = true
      AND (p_branch_code = 'GLOBAL' OR m.branch_code = '*' OR m.branch_code = p_branch_code)
      AND (
        CASE
          WHEN m.role = 'owner' THEN
            CASE WHEN p_branch_code = 'GLOBAL' AND NOT p_write
              THEN p_entity = ANY(ARRAY['menu','settings','customers','suppliers','coupons','offers','priceHistory']::text[])
              ELSE true END
          WHEN m.role = 'manager' THEN
            p_branch_code IN ('KAFR_EL_ARAB','EL_SHOROUK_2')
            AND m.branch_code = p_branch_code
            AND p_entity = ANY(ARRAY[
              'invoices','heldOrders','inventory','moves','recipes','employees','shifts',
              'expenses','purchases','payroll','cafeTables','loyaltyLedger','supplierPayments',
              'cashMovements','cashHandovers','attendance','maintenanceTickets',
              'deliveryZones','deliveryCollections','reservations','auditLogs','notifications'
            ]::text[])
          WHEN p_branch_code = 'GLOBAL' THEN
            CASE m.role
              WHEN 'cashier' THEN
                (NOT p_write AND p_entity = ANY(ARRAY['menu','customers','coupons','offers']::text[]))
                OR (p_write AND p_entity = 'customers')
              WHEN 'kitchen' THEN (NOT p_write AND p_entity = 'menu')
              ELSE false
            END
          WHEN m.role = 'cashier' THEN
            CASE
              WHEN p_entity = 'attendance' THEN
                COALESCE(p_payload->>'employeeId','') = COALESCE(m.employee_key,'')
                AND COALESCE(p_payload->>'branch','') = CASE p_branch_code
                  WHEN 'KAFR_EL_ARAB' THEN 'كفر العرب'
                  WHEN 'EL_SHOROUK_2' THEN 'الشروق 2'
                  ELSE '' END
              WHEN p_entity = 'cashHandovers' THEN
                (COALESCE(p_payload->>'fromEmployeeId','') = COALESCE(m.employee_key,'')
                 OR COALESCE(p_payload->>'toEmployeeId','') = COALESCE(m.employee_key,''))
              WHEN p_entity = 'shifts' THEN
                NOT p_write AND COALESCE(p_payload->>'employeeId','') = COALESCE(m.employee_key,'')
              WHEN p_entity = 'moves' THEN
                p_payload->>'type' IN ('خصم وصفة','خصم مشروب') AND COALESCE(p_payload->>'note','') LIKE 'فاتورة %'
              WHEN NOT p_write THEN
                p_entity = ANY(ARRAY['invoices','heldOrders','cafeTables','loyaltyLedger','inventory','recipes']::text[])
                OR (p_entity = 'shifts' AND COALESCE(p_payload->>'employeeId','') = COALESCE(m.employee_key,''))
                OR (p_entity = 'cashHandovers' AND (p_payload->>'fromEmployeeId' = m.employee_key OR p_payload->>'toEmployeeId' = m.employee_key))
                OR (p_entity = 'moves' AND p_payload->>'type' IN ('خصم وصفة','خصم مشروب') AND COALESCE(p_payload->>'note','') LIKE 'فاتورة %')
              ELSE
                p_entity = ANY(ARRAY['invoices','heldOrders','cafeTables','loyaltyLedger','inventory']::text[])
                OR (p_entity = 'moves' AND p_payload->>'type' IN ('خصم وصفة','خصم مشروب') AND COALESCE(p_payload->>'note','') LIKE 'فاتورة %')
                OR (p_entity = 'cashHandovers' AND (p_payload->>'fromEmployeeId' = m.employee_key OR p_payload->>'toEmployeeId' = m.employee_key))
            END
          WHEN m.role IN ('kitchen','delivery') THEN
            CASE
              WHEN p_entity = 'attendance' THEN
                COALESCE(p_payload->>'employeeId','') = COALESCE(m.employee_key,'')
                AND COALESCE(p_payload->>'branch','') = CASE p_branch_code
                  WHEN 'KAFR_EL_ARAB' THEN 'كفر العرب'
                  WHEN 'EL_SHOROUK_2' THEN 'الشروق 2'
                  ELSE '' END
              WHEN p_entity = 'cashHandovers' THEN
                COALESCE(p_payload->>'fromEmployeeId','') = COALESCE(m.employee_key,'')
                OR COALESCE(p_payload->>'toEmployeeId','') = COALESCE(m.employee_key,'')
              WHEN p_entity = 'shifts' THEN
                NOT p_write AND COALESCE(p_payload->>'employeeId','') = COALESCE(m.employee_key,'')
              WHEN m.role = 'kitchen' THEN
                CASE WHEN NOT p_write THEN p_entity IN ('invoices','heldOrders') ELSE p_entity = 'invoices' END
              WHEN m.role = 'delivery' THEN
                CASE
                  WHEN p_entity = 'invoices' THEN (COALESCE(p_payload->>'deliveryDriverId','') = '' OR p_payload->>'deliveryDriverId' = m.employee_key)
                  WHEN p_entity = 'deliveryZones' THEN NOT p_write
                  WHEN p_entity = 'deliveryCollections' THEN p_payload->>'driverId' = m.employee_key
                  ELSE false
                END
              ELSE false
            END
          ELSE false
        END
      )
  );
$function$;

-- Only the owner can create, update, or remove branch memberships, including managers.
DROP POLICY IF EXISTS "owners can add staff memberships" ON public.cafe_memberships;
CREATE POLICY "owners can add staff memberships"
ON public.cafe_memberships AS PERMISSIVE FOR INSERT TO authenticated
WITH CHECK (
  private.cafe_has_access(org_id, 'GLOBAL', true)
  AND user_id <> (SELECT auth.uid())
  AND role = ANY(ARRAY['cashier','kitchen','delivery','manager']::text[])
  AND branch_code = ANY(ARRAY['KAFR_EL_ARAB','EL_SHOROUK_2']::text[])
  AND length(btrim(COALESCE(employee_key,''))) BETWEEN 1 AND 100
  AND length(btrim(COALESCE(display_name,''))) BETWEEN 1 AND 100
);

DROP POLICY IF EXISTS "owners can remove staff memberships" ON public.cafe_memberships;
CREATE POLICY "owners can remove staff memberships"
ON public.cafe_memberships AS PERMISSIVE FOR DELETE TO authenticated
USING (
  private.cafe_has_access(org_id, 'GLOBAL', true)
  AND role = ANY(ARRAY['cashier','kitchen','delivery','manager']::text[])
);

DROP POLICY IF EXISTS "owners can update staff memberships" ON public.cafe_memberships;
CREATE POLICY "owners can update staff memberships"
ON public.cafe_memberships AS PERMISSIVE FOR UPDATE TO authenticated
USING (
  private.cafe_has_access(org_id, 'GLOBAL', true)
  AND role = ANY(ARRAY['cashier','kitchen','delivery','manager']::text[])
)
WITH CHECK (
  private.cafe_has_access(org_id, 'GLOBAL', true)
  AND user_id <> (SELECT auth.uid())
  AND role = ANY(ARRAY['cashier','kitchen','delivery','manager']::text[])
  AND branch_code = ANY(ARRAY['KAFR_EL_ARAB','EL_SHOROUK_2']::text[])
  AND length(btrim(COALESCE(employee_key,''))) BETWEEN 1 AND 100
  AND length(btrim(COALESCE(display_name,''))) BETWEEN 1 AND 100
);
