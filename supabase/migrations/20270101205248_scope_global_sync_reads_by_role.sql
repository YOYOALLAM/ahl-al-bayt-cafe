-- Match database GLOBAL sync reads to the application's role-specific allowlists.
-- In particular, branch managers must never read GLOBAL customer, supplier, coupon or settings rows.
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
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.cafe_memberships m
    WHERE m.org_id = p_org_id
      AND m.user_id = (SELECT auth.uid())
      AND m.active = true
      AND (
        p_branch_code = 'GLOBAL'
        OR m.branch_code = '*'
        OR m.branch_code = p_branch_code
      )
      AND (
        (
          p_branch_code = 'GLOBAL'
          AND (
            (
              m.role = 'owner'
              AND (
                (NOT p_write AND p_entity = ANY(ARRAY[
                  'menu','settings','customers','suppliers','coupons','offers','priceHistory'
                ]::text[]))
                OR p_write
              )
            )
            OR (
              m.role = 'cashier'
              AND NOT p_write
              AND p_entity = ANY(ARRAY['menu','customers','coupons','offers']::text[])
            )
            OR (
              m.role = 'kitchen'
              AND NOT p_write
              AND p_entity = 'menu'
            )
          )
        )
        OR
        (
          p_branch_code <> 'GLOBAL'
          AND CASE m.role
            WHEN 'owner' THEN true
            WHEN 'manager' THEN
              p_branch_code IN ('KAFR_EL_ARAB','EL_SHOUROUK_2')
              AND m.branch_code = p_branch_code
              AND p_entity = ANY(ARRAY[
                'invoices','heldOrders','inventory','moves','recipes','employees','shifts',
                'expenses','purchases','payroll','cafeTables','loyaltyLedger','supplierPayments',
                'cashMovements','cashHandovers','attendance','maintenanceTickets',
                'deliveryZones','deliveryCollections','reservations','auditLogs','notifications'
              ]::text[])
            WHEN 'cashier' THEN p_entity = ANY(ARRAY[
              'heldOrders','invoices','inventory','moves','shifts','expenses',
              'cafeTables','loyaltyLedger','attendance','cashHandovers','cashMovements',
              'reservations','offers','notifications','stocktakes','deliveryZones',
              'deliveryCollections'
            ]::text[])
            WHEN 'kitchen' THEN p_entity = ANY(ARRAY['invoices','heldOrders']::text[])
            WHEN 'delivery' THEN
              (
                (
                  p_entity = 'invoices'
                  AND (
                    COALESCE(p_payload->>'deliveryDriverId','') = ''
                    OR p_payload->>'deliveryDriverId' = m.employee_key
                  )
                )
                OR (p_entity = 'deliveryZones' AND NOT p_write)
                OR (p_entity = 'deliveryCollections' AND p_payload->>'driverId' = m.employee_key)
              )
            ELSE false
          END
        )
      )
      AND (
        NOT p_write
        OR p_branch_code <> 'GLOBAL'
        OR m.role = 'owner'
      )
  );
$function$;
