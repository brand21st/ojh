-- One order, one live shipment.
-- Shopify sends several webhooks for a new order at the same moment. Each one read "no shipment
-- yet" and inserted its own row, and two rows of one order could then both be booked.
-- Both functions take the same per-order lock, so the check and the write cannot interleave.

-- About 30,000 rows, so this holds writes for well under a second.
create index if not exists shipments_org_order_idx on public.shipments (organization_id, order_id);

create or replace function public.create_order_shipment_once(
  p_organization_id uuid,
  p_order_id uuid,
  p_shipment jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row public.shipments%rowtype;
begin
  if not exists (
    select 1 from public.orders where id = p_order_id and organization_id = p_organization_id
  ) then
    raise exception 'create_order_shipment_once: order not found';
  end if;

  perform pg_advisory_xact_lock(87251413, hashtext(p_organization_id::text || ':' || p_order_id::text));

  -- A FAILED shipment may be replaced only when it cannot be at India Post.
  -- Keep in step with shipmentMayHoldIndiaPostBooking in modules/shipments/service.ts.
  select * into v_row
    from public.shipments
   where organization_id = p_organization_id
     and order_id = p_order_id
     and status <> 'CANCELLED'
     and (
       status <> 'FAILED'
       or booked_at is not null
       or nullif(btrim(barcode), '') is not null
       or nullif(btrim(tracking_number), '') is not null
       or nullif(btrim(provider_ref), '') is not null
       or nullif(metadata ->> 'ceptSubmitIntentAt', '') is not null
     )
   order by booked_at nulls last, created_at
   limit 1;
  if found then
    return jsonb_build_object('created', false, 'shipment', to_jsonb(v_row));
  end if;

  insert into public.shipments (
    organization_id, order_id, customer_id, shipping_address_id, service_code, payment_mode,
    cod_amount, weight_grams, length_cm, width_cm, height_cm, metadata, status
  )
  values (
    p_organization_id,
    p_order_id,
    (p_shipment ->> 'customer_id')::uuid,
    (p_shipment ->> 'shipping_address_id')::uuid,
    p_shipment ->> 'service_code',
    coalesce(p_shipment ->> 'payment_mode', 'PREPAID'),
    coalesce((p_shipment ->> 'cod_amount')::numeric, 0),
    (p_shipment ->> 'weight_grams')::integer,
    (p_shipment ->> 'length_cm')::numeric,
    (p_shipment ->> 'width_cm')::numeric,
    (p_shipment ->> 'height_cm')::numeric,
    coalesce(nullif(p_shipment -> 'metadata', 'null'::jsonb), '{}'::jsonb),
    coalesce(p_shipment ->> 'status', 'DRAFT')::public.shipment_status
  )
  returning * into v_row;

  return jsonb_build_object('created', true, 'shipment', to_jsonb(v_row));
end;
$$;

-- Moves a shipment to BOOKING unless another shipment of its order is, or may be, at India Post.
create or replace function public.claim_order_shipment_booking(
  p_organization_id uuid,
  p_shipment_id uuid,
  p_barcode text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_order_id uuid;
  v_row public.shipments%rowtype;
begin
  select order_id into v_order_id
    from public.shipments
   where id = p_shipment_id and organization_id = p_organization_id;
  if not found then
    return jsonb_build_object('claimed', false);
  end if;

  perform pg_advisory_xact_lock(87251413, hashtext(p_organization_id::text || ':' || v_order_id::text));

  select * into v_row
    from public.shipments
   where organization_id = p_organization_id
     and order_id = v_order_id
     and id <> p_shipment_id
     and status <> 'CANCELLED'
     and (
       booked_at is not null
       or status in ('BOOKING', 'RECOVERY_REQUIRED')
       or nullif(btrim(tracking_number), '') is not null
       or nullif(btrim(provider_ref), '') is not null
       or nullif(metadata ->> 'ceptSubmitIntentAt', '') is not null
     )
   order by booked_at nulls last, created_at
   limit 1;
  if found then
    return jsonb_build_object(
      'claimed', false,
      'sibling', jsonb_build_object(
        'id', v_row.id, 'status', v_row.status, 'booked_at', v_row.booked_at,
        'barcode', v_row.barcode, 'tracking_number', v_row.tracking_number
      )
    );
  end if;

  update public.shipments
     set status = 'BOOKING',
         barcode = coalesce(nullif(btrim(p_barcode), ''), barcode)
   where id = p_shipment_id
     and organization_id = p_organization_id
     and status in ('DRAFT', 'VALIDATING', 'QUEUED', 'FAILED', 'RECOVERY_REQUIRED')
     and booked_at is null
  returning * into v_row;
  if not found then
    return jsonb_build_object('claimed', false);
  end if;

  return jsonb_build_object(
    'claimed', true,
    'shipment', jsonb_build_object(
      'id', v_row.id, 'barcode', v_row.barcode, 'status', v_row.status, 'booked_at', v_row.booked_at
    )
  );
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.create_order_shipment_once(uuid, uuid, jsonb)',
    'public.claim_order_shipment_booking(uuid, uuid, text)'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    begin
      execute format('revoke all on function %s from anon', v_fn);
    exception when undefined_object then null;
    end;
    begin
      execute format('grant execute on function %s to authenticated', v_fn);
    exception when undefined_object then null;
    end;
    begin
      execute format('grant execute on function %s to service_role', v_fn);
    exception when undefined_object then null;
    end;
  end loop;
end
$$;

comment on function public.create_order_shipment_once(uuid, uuid, jsonb) is
  'Creates the shipment of an order, or returns the live one it already has. Serialized per order.';
comment on function public.claim_order_shipment_booking(uuid, uuid, text) is
  'Moves a shipment to BOOKING unless another shipment of the same order is or may be at India Post.';
