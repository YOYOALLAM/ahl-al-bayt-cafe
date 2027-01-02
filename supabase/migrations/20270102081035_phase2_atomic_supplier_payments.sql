-- Phase 2: atomic supplier payment settlement and cash-drawer outflow.
CREATE OR REPLACE FUNCTION private.cafe_commit_supplier_payment_internal(p_org_id uuid, p_branch_code text, p_action_key text, p_purchase jsonb, p_payment jsonb, p_cash_movement jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_hash text;
  v_previous_hash text;
  v_result jsonb;
  v_branch_name text;
  v_purchase_id text;
  v_purchase_payload jsonb:=p_purchase->'payload';
  v_payment_payload jsonb:=p_payment->'payload';
  v_cash_payload jsonb:=p_cash_movement->'payload';
  v_amount numeric;
  v_method text;
  v_shift_id text;
  v_total numeric;
  v_old_paid numeric:=0;
  v_due numeric;
  v_new_status text;
  v_existing public.cafe_sync_records%rowtype;
  v_purchase_written public.cafe_sync_records%rowtype;
  v_payment_written public.cafe_sync_records%rowtype;
  v_cash_written public.cafe_sync_records%rowtype;
begin
  if v_uid is null then raise exception 'A valid Supabase Auth user is required'; end if;
  if p_org_id is null or p_branch_code not in ('KAFR_EL_ARAB','EL_SHOROUK_2') then raise exception 'Invalid organization or branch'; end if;
  if nullif(pg_catalog.btrim(p_action_key),'') is null or length(p_action_key)>240 then raise exception 'A valid idempotency key is required'; end if;
  if jsonb_typeof(p_purchase) is distinct from 'object' or jsonb_typeof(p_payment) is distinct from 'object' then raise exception 'Purchase and payment rows must be objects'; end if;
  if p_cash_movement is not null and jsonb_typeof(p_cash_movement) is distinct from 'object' then raise exception 'Cash movement row must be an object'; end if;

  if not exists(
    select 1 from public.cafe_memberships m
    where m.org_id=p_org_id and m.user_id=v_uid and m.active=true and m.role='owner' and m.branch_code='*'
  ) then raise exception 'Only the active system owner can settle supplier payments'; end if;

  v_hash:=pg_catalog.md5(p_purchase::text||'|'||p_payment::text||'|'||coalesce(p_cash_movement::text,'null'));
  select payload_hash into v_previous_hash from private.cafe_operations_commits
  where org_id=p_org_id and branch_code=p_branch_code and action_key=p_action_key;
  if found then
    if v_previous_hash is distinct from v_hash then raise exception 'Supplier payment idempotency key was reused with different data'; end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'org_id',r.org_id,'branch_code',r.branch_code,'entity',r.entity,'record_key',r.record_key,
      'payload',r.payload,'deleted',r.deleted,'revision',r.revision,'updated_by',r.updated_by,'updated_at',r.updated_at
    )), '[]'::jsonb) into v_result
    from public.cafe_sync_records r
    where r.org_id=p_org_id and r.branch_code=p_branch_code and (
      (r.entity='purchases' and r.record_key=p_purchase->>'record_key')
      or (r.entity='supplierPayments' and r.record_key=p_payment->>'record_key')
      or (p_cash_movement is not null and r.entity='cashMovements' and r.record_key=p_cash_movement->>'record_key')
    );
    return jsonb_build_object('success',true,'already_committed',true,'action','supplier_payment','action_key',p_action_key,'sync_rows',v_result);
  end if;

  v_branch_name:=case p_branch_code when 'KAFR_EL_ARAB' then 'كفر العرب' else 'الشروق 2' end;
  v_purchase_id:=coalesce(p_purchase->>'record_key','');
  v_amount:=coalesce(nullif(v_payment_payload->>'amount','')::numeric,0);
  v_method:=coalesce(v_payment_payload->>'method','');
  v_shift_id:=coalesce(v_payment_payload->>'shiftId','');

  select * into v_existing from public.cafe_sync_records
  where org_id=p_org_id and branch_code=p_branch_code and entity='purchases' and record_key=v_purchase_id
  for update;
  if not found or v_existing.revision<>coalesce(nullif(p_purchase->>'expected_revision','')::bigint,-1) then raise exception 'Purchase revision conflict; refresh and retry'; end if;
  if v_existing.payload->>'branch' is distinct from v_branch_name
     or v_existing.payload->>'payment' is distinct from 'آجل'
     or coalesce(v_existing.payload->>'paymentStatus','unpaid') not in ('unpaid','partial')
     or v_purchase_payload->>'id' is distinct from v_purchase_id
     or v_purchase_payload->>'branch' is distinct from v_branch_name
     or v_purchase_payload->>'supplierId' is distinct from v_existing.payload->>'supplierId'
     or v_purchase_payload->>'total' is distinct from v_existing.payload->>'total' then
    raise exception 'Only an outstanding credit purchase in the same branch can be settled';
  end if;

  if p_payment->>'record_key' is distinct from v_payment_payload->>'id'
     or coalesce(nullif(p_payment->>'expected_revision','')::bigint,-1)<>0
     or v_payment_payload->>'purchaseId' is distinct from v_purchase_id
     or v_payment_payload->>'supplierId' is distinct from v_existing.payload->>'supplierId'
     or v_payment_payload->>'supplierName' is distinct from v_existing.payload->>'supplierName'
     or v_payment_payload->>'branch' is distinct from v_branch_name
     or v_amount<=0
     or v_method not in ('نقدي','بطاقة','تحويل') then
    raise exception 'Supplier payment details are invalid';
  end if;

  select coalesce(sum(coalesce(nullif(r.payload->>'amount','')::numeric,0)),0) into v_old_paid
  from public.cafe_sync_records r
  where r.org_id=p_org_id and r.branch_code=p_branch_code and r.entity='supplierPayments'
    and r.deleted=false and r.payload->>'purchaseId'=v_purchase_id;
  v_total:=coalesce(nullif(v_existing.payload->>'total','')::numeric,0);
  v_due:=v_total-v_old_paid;
  if v_due<=0.004 or v_amount>v_due+0.004 then raise exception 'Payment exceeds outstanding supplier balance'; end if;
  v_new_status:=case when v_due-v_amount<=0.004 then 'paid' else 'partial' end;
  if v_purchase_payload->>'paymentStatus' is distinct from v_new_status then raise exception 'Purchase payment status is incorrect'; end if;

  if v_method='نقدي' then
    if v_shift_id='' or p_cash_movement is null then raise exception 'Cash supplier payments require an open shift and cash movement'; end if;
    if not exists(
      select 1 from public.cafe_sync_records s
      where s.org_id=p_org_id and s.branch_code=p_branch_code and s.entity='shifts'
        and s.record_key=v_shift_id and s.deleted=false and coalesce(s.payload->>'closedAt','')=''
    ) then raise exception 'Cash supplier payment requires an open shift'; end if;
    if p_cash_movement->>'record_key' is distinct from v_cash_payload->>'id'
       or coalesce(nullif(p_cash_movement->>'expected_revision','')::bigint,-1)<>0
       or v_cash_payload->>'branch' is distinct from v_branch_name
       or v_cash_payload->>'shiftId' is distinct from v_shift_id
       or v_cash_payload->>'direction' is distinct from 'out'
       or v_cash_payload->>'type' is distinct from 'supplier_payment'
       or abs(coalesce(nullif(v_cash_payload->>'amount','')::numeric,0)-v_amount)>0.004 then
      raise exception 'Supplier cash movement does not match the payment';
    end if;
  else
    if v_shift_id<>'' or p_cash_movement is not null then raise exception 'Non-cash supplier payments cannot alter the cash drawer'; end if;
  end if;

  v_purchase_payload:=jsonb_set(v_purchase_payload,'{updatedAt}',to_jsonb(v_now::text),true);
  v_purchase_payload:=jsonb_set(v_purchase_payload,'{lastPaymentAt}',to_jsonb(v_now::text),true);
  update public.cafe_sync_records
  set payload=v_purchase_payload,deleted=false,updated_by=v_uid,updated_at=v_now
  where org_id=p_org_id and branch_code=p_branch_code and entity='purchases'
    and record_key=v_purchase_id and revision=(p_purchase->>'expected_revision')::bigint
  returning * into v_purchase_written;
  if not found then raise exception 'Purchase changed while recording supplier payment'; end if;

  v_payment_payload:=jsonb_set(v_payment_payload,'{date}',to_jsonb(v_now::text),true);
  insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
  values(p_org_id,p_branch_code,'supplierPayments',p_payment->>'record_key',v_payment_payload,false,v_uid,v_now)
  returning * into v_payment_written;

  if p_cash_movement is not null then
    v_cash_payload:=jsonb_set(v_cash_payload,'{date}',to_jsonb(v_now::text),true);
    insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
    values(p_org_id,p_branch_code,'cashMovements',p_cash_movement->>'record_key',v_cash_payload,false,v_uid,v_now)
    returning * into v_cash_written;
  end if;

  insert into private.cafe_operations_commits(org_id,branch_code,action_key,action_type,payload_hash,committed_by,committed_at)
  values(p_org_id,p_branch_code,p_action_key,'supplier_payment',v_hash,v_uid,v_now);

  if p_cash_movement is null then
    return jsonb_build_object('success',true,'already_committed',false,'action','supplier_payment','action_key',p_action_key,
      'sync_rows',jsonb_build_array(
        jsonb_build_object('org_id',v_purchase_written.org_id,'branch_code',v_purchase_written.branch_code,'entity',v_purchase_written.entity,'record_key',v_purchase_written.record_key,'payload',v_purchase_written.payload,'deleted',v_purchase_written.deleted,'revision',v_purchase_written.revision,'updated_by',v_purchase_written.updated_by,'updated_at',v_purchase_written.updated_at),
        jsonb_build_object('org_id',v_payment_written.org_id,'branch_code',v_payment_written.branch_code,'entity',v_payment_written.entity,'record_key',v_payment_written.record_key,'payload',v_payment_written.payload,'deleted',v_payment_written.deleted,'revision',v_payment_written.revision,'updated_by',v_payment_written.updated_by,'updated_at',v_payment_written.updated_at)
      )
    );
  end if;
  return jsonb_build_object('success',true,'already_committed',false,'action','supplier_payment','action_key',p_action_key,
    'sync_rows',jsonb_build_array(
      jsonb_build_object('org_id',v_purchase_written.org_id,'branch_code',v_purchase_written.branch_code,'entity',v_purchase_written.entity,'record_key',v_purchase_written.record_key,'payload',v_purchase_written.payload,'deleted',v_purchase_written.deleted,'revision',v_purchase_written.revision,'updated_by',v_purchase_written.updated_by,'updated_at',v_purchase_written.updated_at),
      jsonb_build_object('org_id',v_payment_written.org_id,'branch_code',v_payment_written.branch_code,'entity',v_payment_written.entity,'record_key',v_payment_written.record_key,'payload',v_payment_written.payload,'deleted',v_payment_written.deleted,'revision',v_payment_written.revision,'updated_by',v_payment_written.updated_by,'updated_at',v_payment_written.updated_at),
      jsonb_build_object('org_id',v_cash_written.org_id,'branch_code',v_cash_written.branch_code,'entity',v_cash_written.entity,'record_key',v_cash_written.record_key,'payload',v_cash_written.payload,'deleted',v_cash_written.deleted,'revision',v_cash_written.revision,'updated_by',v_cash_written.updated_by,'updated_at',v_cash_written.updated_at)
    )
  );
end;
$function$

revoke all on function private.cafe_commit_supplier_payment_internal(uuid,text,text,jsonb,jsonb,jsonb) from public,anon;
grant execute on function private.cafe_commit_supplier_payment_internal(uuid,text,text,jsonb,jsonb,jsonb) to authenticated;
CREATE OR REPLACE FUNCTION public.cafe_commit_supplier_payment(p_org_id uuid, p_branch_code text, p_action_key text, p_purchase jsonb, p_payment jsonb, p_cash_movement jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.cafe_commit_supplier_payment_internal(p_org_id,p_branch_code,p_action_key,p_purchase,p_payment,p_cash_movement); $function$

revoke all on function public.cafe_commit_supplier_payment(uuid,text,text,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.cafe_commit_supplier_payment(uuid,text,text,jsonb,jsonb,jsonb) to authenticated;
