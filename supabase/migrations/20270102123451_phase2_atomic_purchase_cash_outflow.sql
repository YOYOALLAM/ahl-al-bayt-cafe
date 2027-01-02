-- Phase 2: cash purchases also reduce the active cash drawer in the same transaction.
drop function if exists public.cafe_commit_purchase_receipt(uuid,text,text,jsonb,jsonb,jsonb);
drop function if exists private.cafe_commit_purchase_receipt_internal(uuid,text,text,jsonb,jsonb,jsonb);
CREATE OR REPLACE FUNCTION private.cafe_commit_purchase_receipt_internal(p_org_id uuid, p_branch_code text, p_action_key text, p_purchase jsonb, p_stock jsonb, p_movement jsonb, p_cash_movement jsonb)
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
  v_supplier_id text;
  v_supplier_name text;
  v_product_id text;
  v_stock_key text;
  v_stock_payload jsonb := p_stock->'payload';
  v_purchase_payload jsonb := p_purchase->'payload';
  v_move_payload jsonb := p_movement->'payload';
  v_cash_payload jsonb := p_cash_movement->'payload';
  v_stock_expected bigint := coalesce(nullif(p_stock->>'expected_revision','')::bigint,-1);
  v_qty numeric;
  v_unit_cost numeric;
  v_total numeric;
  v_old_qty numeric := 0;
  v_new_qty numeric;
  v_payment_method text;
  v_shift_id text;
  v_old_cost numeric := 0;
  v_old_cost_status text;
  v_new_cost numeric := 0;
  v_new_cost_status text;
  v_existing public.cafe_sync_records%rowtype;
  v_purchase_written public.cafe_sync_records%rowtype;
  v_stock_written public.cafe_sync_records%rowtype;
  v_move_written public.cafe_sync_records%rowtype;
  v_cash_written public.cafe_sync_records%rowtype;
begin
  if v_uid is null then raise exception 'A valid Supabase Auth user is required'; end if;
  if p_org_id is null or p_branch_code not in ('KAFR_EL_ARAB','EL_SHOROUK_2') then raise exception 'Invalid organization or branch'; end if;
  if nullif(pg_catalog.btrim(p_action_key),'') is null or length(p_action_key)>240 then raise exception 'A valid idempotency key is required'; end if;

  if not exists(
    select 1 from public.cafe_memberships m
    where m.org_id=p_org_id and m.user_id=v_uid and m.active=true and m.role='owner' and m.branch_code='*'
  ) then raise exception 'Only the active system owner can record supplier purchases'; end if;

  v_hash:=pg_catalog.md5(p_purchase::text||'|'||p_stock::text||'|'||p_movement::text);
  select payload_hash into v_previous_hash
  from private.cafe_operations_commits
  where org_id=p_org_id and branch_code=p_branch_code and action_key=p_action_key;
  if found then
    if v_previous_hash is distinct from v_hash then raise exception 'Purchase idempotency key was reused with different data'; end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'org_id',r.org_id,'branch_code',r.branch_code,'entity',r.entity,'record_key',r.record_key,
      'payload',r.payload,'deleted',r.deleted,'revision',r.revision,'updated_by',r.updated_by,'updated_at',r.updated_at
    )), '[]'::jsonb) into v_result
    from public.cafe_sync_records r
    where r.org_id=p_org_id and r.branch_code=p_branch_code and (
      (r.entity='purchases' and r.record_key=p_purchase->>'record_key')
      or (r.entity='inventory' and r.record_key=p_stock->>'record_key')
      or (r.entity='moves' and r.record_key=p_movement->>'record_key')
      or (p_cash_movement is not null and r.entity='cashMovements' and r.record_key=p_cash_movement->>'record_key')
    );
    return jsonb_build_object('success',true,'already_committed',true,'action','purchase_receipt','action_key',p_action_key,'sync_rows',v_result);
  end if;

  v_branch_name:=case p_branch_code when 'KAFR_EL_ARAB' then 'كفر العرب' else 'الشروق 2' end;
  v_stock_key:=coalesce(p_stock->>'record_key','');
  v_product_id:=coalesce(v_stock_payload->>'productId','');
  v_supplier_id:=coalesce(v_purchase_payload->>'supplierId','');
  v_supplier_name:=coalesce(v_purchase_payload->>'supplierName','');
  v_qty:=coalesce(nullif(v_purchase_payload->>'qty','')::numeric,0);
  v_unit_cost:=coalesce(nullif(v_purchase_payload->>'unitCost','')::numeric,-1);
  v_total:=coalesce(nullif(v_purchase_payload->>'total','')::numeric,-1);
  v_new_qty:=coalesce(nullif(v_stock_payload->>'qty','')::numeric,-1);
  v_payment_method:=coalesce(v_purchase_payload->>'payment','');
  v_shift_id:=coalesce(v_purchase_payload->>'shiftId','');

  if p_cash_movement is not null and jsonb_typeof(p_cash_movement) is distinct from 'object' then raise exception 'Cash movement row must be an object'; end if;
  if jsonb_typeof(p_purchase) is distinct from 'object'
     or jsonb_typeof(p_stock) is distinct from 'object'
     or jsonb_typeof(p_movement) is distinct from 'object'
     or p_purchase->>'record_key' is distinct from v_purchase_payload->>'id'
     or coalesce(v_purchase_payload->>'branch','') is distinct from v_branch_name
     or coalesce(v_purchase_payload->>'unit','') is distinct from 'وحدة'
     or coalesce(v_purchase_payload->>'productId','') is distinct from v_product_id
     or coalesce(v_purchase_payload->>'ingredientId','') is distinct from v_stock_key
     or coalesce(v_purchase_payload->>'item','') is distinct from coalesce(v_stock_payload->>'name','')
     or p_movement->>'record_key' is distinct from v_move_payload->>'id'
     or coalesce(v_move_payload->>'branch','') is distinct from v_branch_name
     or coalesce(v_move_payload->>'type','') is distinct from 'استلام مشروب'
     or v_move_payload->>'productId' is distinct from v_product_id
     or v_move_payload->>'ingredient' is distinct from v_stock_payload->>'name'
     or v_move_payload->>'unit' is distinct from 'وحدة'
     or v_qty<=0 or v_qty>1000 or v_qty<>trunc(v_qty)
     or v_unit_cost<0 or abs(v_total-(v_qty*v_unit_cost))>0.02
     or abs(coalesce(nullif(v_move_payload->>'qty','')::numeric,0)-v_qty)>0.002
     or coalesce(v_move_payload->>'note','') not like '%'||v_supplier_name||'%'
     or v_payment_method not in ('نقدي','بطاقة','تحويل','آجل') then
    raise exception 'Purchase receipt details or arithmetic are invalid';
  end if;
  if coalesce(nullif(p_purchase->>'expected_revision','')::bigint,-1)<>0
     or coalesce(nullif(p_movement->>'expected_revision','')::bigint,-1)<>0 then
    raise exception 'Purchase and movement rows must be new';
  end if;
  if v_payment_method='آجل' then
    if v_purchase_payload->>'paymentStatus' is distinct from 'unpaid' then raise exception 'Credit purchase must start unpaid'; end if;
  else
    if v_purchase_payload->>'paymentStatus' is distinct from 'paid' then raise exception 'Paid purchase status does not match payment method'; end if;
  end if;
  if not exists(
    select 1 from public.cafe_sync_records s
    where s.org_id=p_org_id and s.branch_code='GLOBAL' and s.entity='suppliers'
      and s.record_key=v_supplier_id and s.deleted=false and s.payload->>'name'=v_supplier_name
  ) then raise exception 'Supplier is missing from the central supplier directory'; end if;
  if not exists(
    select 1 from public.cafe_sync_records m
    where m.org_id=p_org_id and m.branch_code='GLOBAL' and m.entity='menu'
      and m.record_key=v_product_id and m.deleted=false
      and coalesce(m.payload->>'active','true')<>'false'
      and coalesce(m.payload->>'cat','')<>'إضافات'
  ) then raise exception 'Only an active finished drink may be received into stock'; end if;
  if v_payment_method='نقدي' then
    if v_shift_id='' or not exists(
      select 1 from public.cafe_sync_records s
      where s.org_id=p_org_id and s.branch_code=p_branch_code and s.entity='shifts'
        and s.record_key=v_shift_id and s.deleted=false and coalesce(s.payload->>'closedAt','')=''
    ) then raise exception 'Cash purchase requires an open shift in the same branch'; end if;
  elsif v_shift_id<>'' then
    raise exception 'Only cash purchases may reference a cash shift';
  end if;
  if v_payment_method='نقدي' then
    if p_cash_movement is null or v_total<=0 then raise exception 'Cash purchases require a positive cash outflow record'; end if;
    if p_cash_movement->>'record_key' is distinct from v_cash_payload->>'id'
       or coalesce(nullif(p_cash_movement->>'expected_revision','')::bigint,-1)<>0
       or v_cash_payload->>'branch' is distinct from v_branch_name
       or v_cash_payload->>'shiftId' is distinct from v_shift_id
       or v_cash_payload->>'direction' is distinct from 'out'
       or v_cash_payload->>'type' is distinct from 'supplier_purchase'
       or abs(coalesce(nullif(v_cash_payload->>'amount','')::numeric,0)-v_total)>0.004 then
      raise exception 'Supplier purchase cash movement does not match the purchase';
    end if;
  elsif p_cash_movement is not null then
    raise exception 'Non-cash purchases cannot alter the cash drawer';
  end if;

  if v_stock_expected=0 then
    if exists(select 1 from public.cafe_sync_records s where s.org_id=p_org_id and s.branch_code=p_branch_code and s.entity='inventory' and s.record_key=v_stock_key) then
      raise exception 'Inventory row already exists';
    end if;
    if v_stock_key is distinct from 'INV_'||p_branch_code||'_'||v_product_id then raise exception 'New inventory key is invalid'; end if;
    v_old_qty:=0;
  elsif v_stock_expected>0 then
    select * into v_existing from public.cafe_sync_records s
    where s.org_id=p_org_id and s.branch_code=p_branch_code and s.entity='inventory' and s.record_key=v_stock_key
    for update;
    if not found or v_existing.revision<>v_stock_expected then raise exception 'Inventory revision conflict'; end if;
    if (v_stock_payload-array['qty','updatedAt','cloudUpdatedAt','min']::text[]) is distinct from (v_existing.payload-array['qty','updatedAt','cloudUpdatedAt','min']::text[]) then
      raise exception 'Purchase cannot change inventory identity fields';
    end if;
    v_old_qty:=coalesce(nullif(v_existing.payload->>'qty','')::numeric,-1);
    if v_old_qty<0 then raise exception 'Existing stock quantity is invalid'; end if;
  else
    raise exception 'Invalid stock revision';
  end if;
  if abs((v_new_qty-v_old_qty)-v_qty)>0.002 then raise exception 'Inventory quantity does not equal received purchase quantity'; end if;

  insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
  values(p_org_id,p_branch_code,'purchases',p_purchase->>'record_key',jsonb_set(v_purchase_payload,'{updatedAt}',to_jsonb(v_now::text),true),false,v_uid,v_now)
  returning * into v_purchase_written;
  if v_stock_expected=0 then
    insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
    values(p_org_id,p_branch_code,'inventory',v_stock_key,jsonb_set(v_stock_payload,'{updatedAt}',to_jsonb(v_now::text),true),false,v_uid,v_now)
    returning * into v_stock_written;
  else
    update public.cafe_sync_records set payload=jsonb_set(v_stock_payload,'{updatedAt}',to_jsonb(v_now::text),true),deleted=false,updated_by=v_uid,updated_at=v_now
    where org_id=p_org_id and branch_code=p_branch_code and entity='inventory' and record_key=v_stock_key and revision=v_stock_expected
    returning * into v_stock_written;
    if not found then raise exception 'Inventory changed while committing purchase receipt'; end if;
  end if;
  insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
  values(p_org_id,p_branch_code,'moves',p_movement->>'record_key',jsonb_set(v_move_payload,'{date}',to_jsonb(v_now::text),true),false,v_uid,v_now)
  returning * into v_move_written;
  if p_cash_movement is not null then
    v_cash_payload:=jsonb_set(v_cash_payload,'{date}',to_jsonb(v_now::text),true);
    insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
    values(p_org_id,p_branch_code,'cashMovements',p_cash_movement->>'record_key',v_cash_payload,false,v_uid,v_now)
    returning * into v_cash_written;
  end if;

  if v_unit_cost>0 then
    select cost_per_unit,cost_status into v_old_cost,v_old_cost_status
    from public.cafe_inventory_costs
    where org_id=p_org_id and branch_code=p_branch_code and ingredient_id=v_stock_key
    for update;
    if v_old_qty=0 then
      v_new_cost:=v_unit_cost;v_new_cost_status:='تكلفة آخر شراء';
    elsif coalesce(v_old_cost,0)>0 and coalesce(v_old_cost_status,'') not like 'مراجعة مطلوبة%' then
      v_new_cost:=round(((v_old_qty*v_old_cost)+(v_qty*v_unit_cost))/(v_old_qty+v_qty),4);v_new_cost_status:='متوسط تكلفة مرجح';
    else
      v_new_cost:=0;v_new_cost_status:='مراجعة مطلوبة — تكلفة الرصيد السابق غير معروفة';
    end if;
    insert into public.cafe_inventory_costs(org_id,branch_code,ingredient_id,ingredient_name,unit,cost_per_unit,cost_status,cost_updated_at,updated_by)
    values(p_org_id,p_branch_code,v_stock_key,v_stock_payload->>'name','وحدة',v_new_cost,v_new_cost_status,v_now,v_uid)
    on conflict (org_id,branch_code,ingredient_id) do update
    set ingredient_name=excluded.ingredient_name,unit=excluded.unit,cost_per_unit=excluded.cost_per_unit,
        cost_status=excluded.cost_status,cost_updated_at=excluded.cost_updated_at,updated_by=excluded.updated_by;
  end if;

  insert into private.cafe_operations_commits(org_id,branch_code,action_key,action_type,payload_hash,committed_by,committed_at)
  values(p_org_id,p_branch_code,p_action_key,'purchase_receipt',v_hash,v_uid,v_now);

  return jsonb_build_object('success',true,'already_committed',false,'action','purchase_receipt','action_key',p_action_key,
    'sync_rows',jsonb_build_array(
      jsonb_build_object('org_id',v_purchase_written.org_id,'branch_code',v_purchase_written.branch_code,'entity',v_purchase_written.entity,'record_key',v_purchase_written.record_key,'payload',v_purchase_written.payload,'deleted',v_purchase_written.deleted,'revision',v_purchase_written.revision,'updated_by',v_purchase_written.updated_by,'updated_at',v_purchase_written.updated_at),
      jsonb_build_object('org_id',v_stock_written.org_id,'branch_code',v_stock_written.branch_code,'entity',v_stock_written.entity,'record_key',v_stock_written.record_key,'payload',v_stock_written.payload,'deleted',v_stock_written.deleted,'revision',v_stock_written.revision,'updated_by',v_stock_written.updated_by,'updated_at',v_stock_written.updated_at),
      jsonb_build_object('org_id',v_move_written.org_id,'branch_code',v_move_written.branch_code,'entity',v_move_written.entity,'record_key',v_move_written.record_key,'payload',v_move_written.payload,'deleted',v_move_written.deleted,'revision',v_move_written.revision,'updated_by',v_move_written.updated_by,'updated_at',v_move_written.updated_at)
    ) || case when p_cash_movement is not null then jsonb_build_array(
      jsonb_build_object('org_id',v_cash_written.org_id,'branch_code',v_cash_written.branch_code,'entity',v_cash_written.entity,'record_key',v_cash_written.record_key,'payload',v_cash_written.payload,'deleted',v_cash_written.deleted,'revision',v_cash_written.revision,'updated_by',v_cash_written.updated_by,'updated_at',v_cash_written.updated_at)
    ) else '[]'::jsonb end
  );
end;
$function$
;
revoke all on function private.cafe_commit_purchase_receipt_internal(uuid,text,text,jsonb,jsonb,jsonb,jsonb) from public,anon;
grant execute on function private.cafe_commit_purchase_receipt_internal(uuid,text,text,jsonb,jsonb,jsonb,jsonb) to authenticated;
CREATE OR REPLACE FUNCTION public.cafe_commit_purchase_receipt(p_org_id uuid, p_branch_code text, p_action_key text, p_purchase jsonb, p_stock jsonb, p_movement jsonb, p_cash_movement jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.cafe_commit_purchase_receipt_internal(p_org_id,p_branch_code,p_action_key,p_purchase,p_stock,p_movement,p_cash_movement); $function$
;
revoke all on function public.cafe_commit_purchase_receipt(uuid,text,text,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.cafe_commit_purchase_receipt(uuid,text,text,jsonb,jsonb,jsonb,jsonb) to authenticated;
