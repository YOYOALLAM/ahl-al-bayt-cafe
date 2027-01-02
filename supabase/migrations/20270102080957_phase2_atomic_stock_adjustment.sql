-- Phase 2: atomic manual finished-drink stock adjustments.
alter table private.cafe_operations_commits drop constraint if exists cafe_operations_commits_branch_code_check;
alter table private.cafe_operations_commits add constraint cafe_operations_commits_branch_code_check check (branch_code in ('KAFR_EL_ARAB','EL_SHOROUK_2'));

CREATE OR REPLACE FUNCTION private.cafe_commit_stock_adjustment_internal(p_org_id uuid, p_branch_code text, p_action_key text, p_stock jsonb, p_movement jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_role text;
  v_hash text;
  v_previous_hash text;
  v_result jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_branch_name text;
  v_stock_key text;
  v_stock_payload jsonb;
  v_move_payload jsonb;
  v_expected bigint;
  v_old_qty numeric := 0;
  v_new_qty numeric;
  v_move_qty numeric;
  v_move_type text;
  v_existing public.cafe_sync_records%rowtype;
  v_stock_written public.cafe_sync_records%rowtype;
  v_move_written public.cafe_sync_records%rowtype;
begin
  if v_uid is null then raise exception 'A valid Supabase Auth user is required'; end if;
  if p_org_id is null or p_branch_code not in ('KAFR_EL_ARAB','EL_SHOROUK_2') then raise exception 'Invalid organization or branch'; end if;
  if nullif(pg_catalog.btrim(p_action_key),'') is null or length(p_action_key)>240 then raise exception 'A valid idempotency key is required'; end if;
  if jsonb_typeof(p_stock) is distinct from 'object' or jsonb_typeof(p_movement) is distinct from 'object' then raise exception 'Stock and movement records must be objects'; end if;

  select m.role into v_role
  from public.cafe_memberships m
  where m.org_id=p_org_id and m.user_id=v_uid and m.active=true
    and ((m.role='owner' and m.branch_code='*') or (m.role='manager' and m.branch_code=p_branch_code))
  order by case m.role when 'owner' then 0 else 1 end
  limit 1;
  if v_role is null then raise exception 'Only the active owner or assigned branch manager may adjust stock'; end if;

  v_hash:=pg_catalog.md5(p_stock::text||'|'||p_movement::text);
  select payload_hash into v_previous_hash from private.cafe_operations_commits
  where org_id=p_org_id and branch_code=p_branch_code and action_key=p_action_key;
  if found then
    if v_previous_hash is distinct from v_hash then raise exception 'Stock adjustment key was reused with different data'; end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'org_id',r.org_id,'branch_code',r.branch_code,'entity',r.entity,'record_key',r.record_key,
      'payload',r.payload,'deleted',r.deleted,'revision',r.revision,'updated_by',r.updated_by,'updated_at',r.updated_at
    )), '[]'::jsonb) into v_result
    from public.cafe_sync_records r
    where r.org_id=p_org_id and r.branch_code=p_branch_code
      and ((r.entity='inventory' and r.record_key=p_stock->>'record_key')
        or (r.entity='moves' and r.record_key=p_movement->>'record_key'));
    return jsonb_build_object('success',true,'already_committed',true,'action','stock_adjustment','action_key',p_action_key,'sync_rows',v_result);
  end if;

  v_stock_key:=coalesce(p_stock->>'record_key','');
  v_stock_payload:=p_stock->'payload';
  v_move_payload:=p_movement->'payload';
  v_expected:=coalesce(nullif(p_stock->>'expected_revision','')::bigint,-1);
  v_branch_name:=case p_branch_code when 'KAFR_EL_ARAB' then 'كفر العرب' else 'الشروق 2' end;
  v_new_qty:=coalesce(nullif(v_stock_payload->>'qty','')::numeric,-1);
  v_move_qty:=coalesce(nullif(v_move_payload->>'qty','')::numeric,0);
  v_move_type:=coalesce(v_move_payload->>'type','');

  if v_stock_key='' or jsonb_typeof(v_stock_payload) is distinct from 'object'
     or jsonb_typeof(v_move_payload) is distinct from 'object'
     or coalesce(v_stock_payload->>'productId','')=''
     or v_new_qty<0 or v_move_qty<=0
     or v_stock_payload->>'branch' is distinct from v_branch_name
     or v_stock_payload->>'unit' is distinct from 'وحدة'
     or v_move_payload->>'branch' is distinct from v_branch_name
     or v_move_payload->>'productId' is distinct from v_stock_payload->>'productId'
     or v_move_payload->>'ingredient' is distinct from v_stock_payload->>'name'
     or v_move_payload->>'unit' is distinct from 'وحدة'
     or p_movement->>'record_key' is distinct from v_move_payload->>'id'
     or coalesce(nullif(p_movement->>'expected_revision','')::bigint,-1)<>0 then
    raise exception 'Stock or movement identity is invalid';
  end if;
  if v_move_type not in ('رصيد افتتاحي','وارد','هالك','صرف يدوي') then raise exception 'Unsupported manual stock movement'; end if;
  if not exists(
    select 1 from public.cafe_sync_records m
    where m.org_id=p_org_id and m.branch_code='GLOBAL' and m.entity='menu'
      and m.record_key=v_stock_payload->>'productId' and m.deleted=false
      and coalesce(m.payload->>'active','true')<>'false'
      and coalesce(m.payload->>'cat','')<>'إضافات'
  ) then raise exception 'Only an active finished drink can receive stock'; end if;

  if v_expected=0 then
    if exists(select 1 from public.cafe_sync_records r where r.org_id=p_org_id and r.branch_code=p_branch_code and r.entity='inventory' and r.record_key=v_stock_key) then
      raise exception 'Inventory record already exists; refresh before retrying';
    end if;
    if v_stock_key is distinct from 'INV_'||p_branch_code||'_'||(v_stock_payload->>'productId') then raise exception 'New inventory key is invalid'; end if;
    v_old_qty:=0;
  elsif v_expected>0 then
    select * into v_existing from public.cafe_sync_records r
    where r.org_id=p_org_id and r.branch_code=p_branch_code and r.entity='inventory' and r.record_key=v_stock_key
    for update;
    if not found or v_existing.revision<>v_expected then raise exception 'Inventory revision conflict; refresh and retry'; end if;
    if (v_stock_payload - array['qty','updatedAt','cloudUpdatedAt','min']::text[])
       is distinct from (v_existing.payload - array['qty','updatedAt','cloudUpdatedAt','min']::text[]) then
      raise exception 'Stock identity fields cannot change during a quantity adjustment';
    end if;
    v_old_qty:=coalesce(nullif(v_existing.payload->>'qty','')::numeric,-1);
    if v_old_qty<0 then raise exception 'Existing stock quantity is invalid'; end if;
  else
    raise exception 'Invalid stock revision';
  end if;
  if coalesce(nullif(v_stock_payload->>'min','')::numeric,0)<0 then raise exception 'Stock alert minimum cannot be negative'; end if;

  if v_move_type in ('هالك','صرف يدوي') then
    if v_move_qty>v_old_qty or abs((v_old_qty-v_new_qty)-v_move_qty)>0.002 then raise exception 'Stock deduction exceeds available quantity or does not match movement'; end if;
    if length(btrim(coalesce(v_move_payload->>'note','')))<4 then raise exception 'A clear reason is required for waste or manual stock out'; end if;
  else
    if abs((v_new_qty-v_old_qty)-v_move_qty)>0.002 then raise exception 'Stock receipt does not match the inventory increase'; end if;
  end if;

  v_stock_payload:=jsonb_set(v_stock_payload,'{updatedAt}',to_jsonb(v_now::text),true);
  v_move_payload:=jsonb_set(v_move_payload,'{date}',to_jsonb(v_now::text),true);
  if v_expected=0 then
    insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
    values(p_org_id,p_branch_code,'inventory',v_stock_key,v_stock_payload,false,v_uid,v_now)
    returning * into v_stock_written;
  else
    update public.cafe_sync_records set payload=v_stock_payload,deleted=false,updated_by=v_uid,updated_at=v_now
    where org_id=p_org_id and branch_code=p_branch_code and entity='inventory' and record_key=v_stock_key and revision=v_expected
    returning * into v_stock_written;
    if not found then raise exception 'Concurrent stock update detected'; end if;
  end if;
  insert into public.cafe_sync_records(org_id,branch_code,entity,record_key,payload,deleted,updated_by,updated_at)
  values(p_org_id,p_branch_code,'moves',p_movement->>'record_key',v_move_payload,false,v_uid,v_now)
  returning * into v_move_written;

  insert into private.cafe_operations_commits(org_id,branch_code,action_key,action_type,payload_hash,committed_by,committed_at)
  values(p_org_id,p_branch_code,p_action_key,'stock_adjustment',v_hash,v_uid,v_now);

  return jsonb_build_object('success',true,'already_committed',false,'action','stock_adjustment','action_key',p_action_key,
    'sync_rows',jsonb_build_array(
      jsonb_build_object('org_id',v_stock_written.org_id,'branch_code',v_stock_written.branch_code,'entity',v_stock_written.entity,'record_key',v_stock_written.record_key,'payload',v_stock_written.payload,'deleted',v_stock_written.deleted,'revision',v_stock_written.revision,'updated_by',v_stock_written.updated_by,'updated_at',v_stock_written.updated_at),
      jsonb_build_object('org_id',v_move_written.org_id,'branch_code',v_move_written.branch_code,'entity',v_move_written.entity,'record_key',v_move_written.record_key,'payload',v_move_written.payload,'deleted',v_move_written.deleted,'revision',v_move_written.revision,'updated_by',v_move_written.updated_by,'updated_at',v_move_written.updated_at)
    )
  );
end;
$function$

revoke all on function private.cafe_commit_stock_adjustment_internal(uuid,text,text,jsonb,jsonb) from public,anon;
grant execute on function private.cafe_commit_stock_adjustment_internal(uuid,text,text,jsonb,jsonb) to authenticated;
CREATE OR REPLACE FUNCTION public.cafe_commit_stock_adjustment(p_org_id uuid, p_branch_code text, p_action_key text, p_stock jsonb, p_movement jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.cafe_commit_stock_adjustment_internal(p_org_id,p_branch_code,p_action_key,p_stock,p_movement); $function$

revoke all on function public.cafe_commit_stock_adjustment(uuid,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.cafe_commit_stock_adjustment(uuid,text,text,jsonb,jsonb) to authenticated;
