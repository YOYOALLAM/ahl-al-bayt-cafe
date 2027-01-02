ALTER TABLE public.cafe_web_orders
  ADD COLUMN IF NOT EXISTS delivery_zone_id text,
  ADD COLUMN IF NOT EXISTS delivery_address text,
  ADD COLUMN IF NOT EXISTS delivery_fee numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_latitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS delivery_longitude numeric(10,7);

ALTER TABLE public.cafe_web_orders
  DROP CONSTRAINT IF EXISTS cafe_web_orders_delivery_fee_nonnegative,
  ADD CONSTRAINT cafe_web_orders_delivery_fee_nonnegative CHECK (delivery_fee >= 0),
  DROP CONSTRAINT IF EXISTS cafe_web_orders_delivery_coordinates_valid,
  ADD CONSTRAINT cafe_web_orders_delivery_coordinates_valid CHECK (
    (delivery_latitude IS NULL AND delivery_longitude IS NULL)
    OR (delivery_latitude BETWEEN -90 AND 90 AND delivery_longitude BETWEEN -180 AND 180)
  );

DROP FUNCTION public.cafe_web_create_order_internal(text,text,text,text,text,jsonb,text,text,text);
CREATE OR REPLACE FUNCTION public.cafe_web_create_order_internal(p_branch_code text, p_customer_name text, p_phone text, p_phone_hash text, p_note text, p_items jsonb, p_payment_method text, p_idempotency_key text, p_tracking_token_hash text, p_order_type text, p_delivery_zone_id text, p_delivery_address text, p_delivery_latitude numeric, p_delivery_longitude numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org_id uuid := 'a11b0000-0000-4000-8000-000000000001'::uuid;
  v_existing public.cafe_web_orders%rowtype;
  v_settings jsonb;
  v_item jsonb;
  v_menu jsonb;
  v_clean_items jsonb := '[]'::jsonb;
  v_id text;
  v_qty integer;
  v_sugar text;
  v_price numeric(12,2);
  v_line numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_service_rate numeric(5,2) := 0;
  v_tax_rate numeric(5,2) := 0;
  v_service_amount numeric(12,2) := 0;
  v_tax_amount numeric(12,2) := 0;
  v_total numeric(12,2) := 0;
  v_order_no text;
  v_next bigint;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_count integer;
  v_delivery_zone jsonb;
  v_delivery_fee numeric(12,2) := 0;
  v_delivery_tax_mode text := 'unconfirmed';
  v_tax_base numeric(12,2) := 0;
begin
  if p_branch_code not in ('KAFR_EL_ARAB','EL_SHOROUK_2') then
    raise exception 'Invalid cafe branch';
  end if;
  if pg_catalog.length(pg_catalog.btrim(coalesce(p_customer_name,''))) < 2
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_customer_name,''))) > 80 then
    raise exception 'Customer name must contain 2 to 80 characters';
  end if;
  if coalesce(p_phone,'') !~ '^[0-9]{10,15}$' then
    raise exception 'Invalid normalized phone number';
  end if;
  if coalesce(p_phone_hash,'') !~ '^[a-f0-9]{64}$'
     or coalesce(p_tracking_token_hash,'') !~ '^[a-f0-9]{64}$'
     or coalesce(p_idempotency_key,'') !~ '^[A-Fa-f0-9-]{32,36}$' then
    raise exception 'Invalid order security or idempotency token';
  end if;
  if p_order_type not in ('pickup','delivery') then
    raise exception 'Unsupported order type';
  end if;
  if p_order_type = 'pickup' then
    if p_payment_method not in ('cash_at_pickup','card_at_pickup','wallet_at_pickup') then
      raise exception 'Unsupported pickup payment method';
    end if;
    if coalesce(p_delivery_zone_id,'') <> '' or coalesce(p_delivery_address,'') <> ''
       or p_delivery_latitude is not null or p_delivery_longitude is not null then
      raise exception 'Pickup orders cannot contain delivery details';
    end if;
  else
    if p_payment_method <> 'cash_on_delivery' then
      raise exception 'Delivery orders currently support cash on delivery only';
    end if;
    if coalesce(pg_catalog.length(pg_catalog.btrim(p_delivery_zone_id)),0) < 2
       or pg_catalog.length(pg_catalog.btrim(coalesce(p_delivery_address,''))) < 8
       or pg_catalog.length(pg_catalog.btrim(coalesce(p_delivery_address,''))) > 400 then
      raise exception 'A valid delivery zone and address are required';
    end if;
    if (p_delivery_latitude is null) <> (p_delivery_longitude is null)
       or (p_delivery_latitude is not null and (p_delivery_latitude < -90 or p_delivery_latitude > 90))
       or (p_delivery_longitude is not null and (p_delivery_longitude < -180 or p_delivery_longitude > 180)) then
      raise exception 'Invalid delivery coordinates';
    end if;
    select r.payload into v_delivery_zone
    from public.cafe_sync_records r
    where r.org_id=v_org_id and r.branch_code=p_branch_code
      and r.entity='deliveryZones' and r.record_key=p_delivery_zone_id and r.deleted=false
    limit 1;
    if v_delivery_zone is null or coalesce(v_delivery_zone->>'active','true')='false' then
      raise exception 'The selected delivery zone is unavailable';
    end if;
    v_delivery_fee := coalesce(nullif(v_delivery_zone->>'fee','')::numeric,-1);
    if v_delivery_fee < 0 or v_delivery_fee > 5000 then
      raise exception 'Invalid delivery fee configuration';
    end if;
  end if;
  if pg_catalog.jsonb_typeof(p_items) is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_items) < 1
     or pg_catalog.jsonb_array_length(p_items) > 40 then
    raise exception 'Order must contain between 1 and 40 product lines';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_hash, 0));

  select * into v_existing
  from public.cafe_web_orders
  where org_id=v_org_id and branch_code=p_branch_code and idempotency_key=p_idempotency_key;
  if found then
    if v_existing.tracking_token_hash is distinct from p_tracking_token_hash then
      raise exception 'Idempotency key was already used';
    end if;
    return pg_catalog.jsonb_build_object(
      'ok',true,'duplicate',true,'order_no',v_existing.order_no,'id',v_existing.id,
      'branch_code',v_existing.branch_code,'status',v_existing.status,
      'order_type',v_existing.order_type,'delivery_zone_id',v_existing.delivery_zone_id,
      'delivery_fee',v_existing.delivery_fee,'subtotal',v_existing.subtotal,
      'service_rate',v_existing.service_rate,'service_amount',v_existing.service_amount,
      'tax_rate',v_existing.tax_rate,'tax_amount',v_existing.tax_amount,
      'total',v_existing.total,'created_at',v_existing.created_at
    );
  end if;

  select pg_catalog.count(*)::integer into v_count
  from public.cafe_web_orders
  where phone_hash=p_phone_hash and created_at > v_now - interval '15 minutes'
    and status <> 'cancelled';
  if v_count >= 4 then
    raise exception 'Order limit reached. Please try again later.';
  end if;

  for v_item in select value from pg_catalog.jsonb_array_elements(p_items) as x(value) loop
    v_id := pg_catalog.btrim(coalesce(v_item->>'id',''));
    v_qty := coalesce(nullif(v_item->>'qty','')::integer,0);
    v_sugar := coalesce(nullif(v_item->>'sugar',''),'عادي');
    if v_id = '' or v_qty < 1 or v_qty > 20 then
      raise exception 'Invalid product or quantity';
    end if;
    if v_sugar not in ('عادي','قليل','بدون سكر') then
      raise exception 'Unsupported drink customization';
    end if;

    select r.payload into v_menu
    from public.cafe_sync_records r
    where r.org_id=v_org_id and r.branch_code='GLOBAL'
      and r.entity='menu' and r.record_key=v_id and r.deleted=false
    limit 1;
    if v_menu is null or coalesce(v_menu->>'active','true')='false' then
      raise exception 'A selected menu item is unavailable. Refresh the menu.';
    end if;
    if coalesce(v_menu->>'cat','') not in ('ساخنة','باردة','إضافات')
       or coalesce(v_menu->>'name','') = '' then
      raise exception 'A selected menu item is not orderable';
    end if;
    v_price := coalesce(nullif(v_menu->>'price','')::numeric, -1);
    if v_price < 0 or v_price > 100000 then
      raise exception 'Invalid server menu price';
    end if;
    v_line := pg_catalog.round(v_price * v_qty, 2);
    v_subtotal := v_subtotal + v_line;
    v_clean_items := v_clean_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'id',v_id,'name',v_menu->>'name','en',v_menu->>'en',
        'category',v_menu->>'cat','qty',v_qty,'price',v_price,
        'line',v_line,'sugar',case when v_menu->>'cat'='إضافات' then '' else v_sugar end
      )
    );
  end loop;

  select r.payload into v_settings
  from public.cafe_sync_records r
  where r.org_id=v_org_id and r.branch_code='GLOBAL'
    and r.entity='settings' and r.record_key='app-settings' and r.deleted=false
  limit 1;
  v_service_rate := coalesce(nullif(v_settings->>'service','')::numeric,0);
  v_tax_rate := coalesce(nullif(v_settings->>'tax','')::numeric,0);
  if coalesce((v_settings->>'webOrdersEnabled')::boolean,false) is not true
     or coalesce((v_settings->>'taxSettingsConfirmed')::boolean,false) is not true then
    raise exception 'Online order activation and tax review are required';
  end if;
  if p_order_type = 'delivery' then
    if coalesce((v_settings->>'deliveryEnabled')::boolean,false) is not true then
      raise exception 'Online delivery is not enabled by the owner';
    end if;
    v_delivery_tax_mode := coalesce(v_settings->>'deliveryFeeTaxMode','unconfirmed');
    if v_delivery_tax_mode not in ('excluded','taxable') then
      raise exception 'Delivery fee tax treatment has not been confirmed';
    end if;
  end if;
  if v_service_rate < 0 or v_service_rate > 20 or v_tax_rate < 0 or v_tax_rate > 20 then
    raise exception 'Owner fee configuration is outside allowed bounds';
  end if;
  v_service_amount := pg_catalog.round(v_subtotal * v_service_rate / 100,2);
  v_tax_base := v_subtotal + case when p_order_type='delivery' and v_delivery_tax_mode='taxable' then v_delivery_fee else 0 end;
  v_tax_amount := pg_catalog.round(v_tax_base * v_tax_rate / 100,2);
  v_total := pg_catalog.round(v_subtotal + v_service_amount + v_tax_amount + v_delivery_fee,2);

  if p_branch_code='KAFR_EL_ARAB' then
    v_next := pg_catalog.nextval('public.cafe_web_order_kafr_seq'::regclass);
    v_order_no := 'WEB-KA-' || pg_catalog.lpad(v_next::text,6,'0');
  else
    v_next := pg_catalog.nextval('public.cafe_web_order_shorouk_seq'::regclass);
    v_order_no := 'WEB-SH-' || pg_catalog.lpad(v_next::text,6,'0');
  end if;

  insert into public.cafe_web_orders (
    org_id,branch_code,order_no,idempotency_key,tracking_token_hash,phone_hash,
    customer_name,phone,note,order_type,delivery_zone_id,delivery_address,delivery_fee,
    delivery_latitude,delivery_longitude,payment_method,payment_status,items,
    subtotal,service_rate,service_amount,tax_rate,tax_amount,total,status,events,created_at,updated_at
  ) values (
    v_org_id,p_branch_code,v_order_no,p_idempotency_key,p_tracking_token_hash,p_phone_hash,
    pg_catalog.btrim(p_customer_name),p_phone,left(coalesce(p_note,''),500),p_order_type,
    nullif(p_delivery_zone_id,''),nullif(p_delivery_address,''),v_delivery_fee,
    p_delivery_latitude,p_delivery_longitude,p_payment_method,'unpaid',v_clean_items,
    v_subtotal,v_service_rate,v_service_amount,v_tax_rate,v_tax_amount,v_total,'pending',
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('status','pending','at',v_now,'order_type',p_order_type)),v_now,v_now
  ) returning * into v_existing;

  return pg_catalog.jsonb_build_object(
    'ok',true,'duplicate',false,'id',v_existing.id,'order_no',v_existing.order_no,
    'branch_code',v_existing.branch_code,'status',v_existing.status,
    'order_type',v_existing.order_type,'delivery_zone_id',v_existing.delivery_zone_id,
    'delivery_fee',v_existing.delivery_fee,'items',v_existing.items,'subtotal',v_existing.subtotal,
    'service_rate',v_existing.service_rate,'service_amount',v_existing.service_amount,
    'tax_rate',v_existing.tax_rate,'tax_amount',v_existing.tax_amount,
    'total',v_existing.total,'payment_method',v_existing.payment_method,
    'created_at',v_existing.created_at
  );
end;
$function$
;
REVOKE ALL ON FUNCTION public.cafe_web_create_order_internal(text,text,text,text,text,jsonb,text,text,text,text,text,text,numeric,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cafe_web_create_order_internal(text,text,text,text,text,jsonb,text,text,text,text,text,text,numeric,numeric) TO service_role;
