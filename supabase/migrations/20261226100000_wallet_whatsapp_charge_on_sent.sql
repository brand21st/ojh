-- Charge WhatsApp notices when they are sent.
--
-- The charge used to wait for a 'delivered' report from VaChat. Those reports
-- stopped arriving, so every hold ran out and no notice was ever charged.
-- Now 'sent' takes the held money. If a 'failed' or 'not billable' report comes
-- later, and the message was not delivered, the money goes back to the wallet.
--
-- Changes one function only. It does not touch notices sent before it runs.

create or replace function public.wallet_whatsapp_settle(
  p_org uuid,
  p_external_ref text,
  p_outcome text,
  p_category text default null,
  p_provider_message_id text default null,
  p_whatsapp_message_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  w public.wallets;
  rec public.whatsapp_usage_records;
  r public.wallet_pricing_rules;
  v_outcome text := lower(coalesce(p_outcome, ''));
  v_category text := upper(nullif(btrim(coalesce(p_category, '')), ''));
  v_charge bigint;
  v_cap jsonb;
  v_debit jsonb;
  v_prev_outcome text;
begin
  w := public.wallet__lock(p_org);
  select * into rec from public.whatsapp_usage_records
  where organization_id = p_org and external_ref = btrim(coalesce(p_external_ref, '')) for update;
  if not found then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;

  v_prev_outcome := rec.provider_status;

  update public.whatsapp_usage_records
  set provider_status = coalesce(nullif(v_outcome, ''), provider_status),
      provider_message_id = coalesce(p_provider_message_id, provider_message_id),
      whatsapp_message_id = coalesce(p_whatsapp_message_id, whatsapp_message_id),
      category = case when v_category in ('MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE', 'OTHER') then v_category else category end
  where id = rec.id
  returning * into rec;

  if v_outcome in ('failed', 'not_billable', 'send_error') then
    if rec.status = 'RESERVED' then
      perform public.wallet_release(rec.reservation_id, v_outcome);
      update public.whatsapp_usage_records set status = 'RELEASED', reject_reason = v_outcome where id = rec.id;
      return jsonb_build_object('status', 'RELEASED', 'recordId', rec.id);
    end if;
    -- Charged when it was sent, then the provider said it never arrived: give the money back once.
    if rec.status = 'CHARGED' and rec.ledger_id is not null
      and coalesce(v_prev_outcome, '') not in ('delivered', 'read') then
      perform public.wallet_reverse_usage(rec.ledger_id, 'WhatsApp message not delivered');
      update public.whatsapp_usage_records
      set status = 'RELEASED', reject_reason = v_outcome, charge_micros = 0
      where id = rec.id;
      return jsonb_build_object('status', 'REFUNDED', 'recordId', rec.id);
    end if;
    -- A failure report after a delivery does not undo a billed message.
    return jsonb_build_object('status', 'DUPLICATE', 'recordStatus', rec.status);
  end if;

  -- 'sent' settles an open hold. It never charges a notice whose hold is already closed.
  if v_outcome not in ('delivered', 'read') and not (v_outcome = 'sent' and rec.status = 'RESERVED') then
    return jsonb_build_object('status', 'PENDING', 'recordStatus', rec.status);
  end if;

  if rec.status in ('CHARGED', 'FREE', 'BLOCKED') then
    return jsonb_build_object('status', 'DUPLICATE', 'recordStatus', rec.status);
  end if;

  -- Price at the category the provider reported, never above what was held.
  if rec.status = 'RESERVED' then
    select * into r from public.wallet_pricing_rules where id = rec.pricing_rule_id;
    v_charge := rec.hold_micros;
    if v_category is not null then
      r := public.wallet_resolve_price('whatsapp', p_org, rec.category, rec.country_code, rec.provider, '*', '*', rec.created_at);
      if r.id is not null then
        v_charge := least(rec.hold_micros, public.wallet_charge_micros(r.per_unit_micros, 0, 0, r.markup_bps, r.discount_bps, 1, 0, 0));
      end if;
    end if;
    v_cap := public.wallet_capture(rec.reservation_id, v_charge, 'WhatsApp ' || replace(rec.event, '_', ' '),
      jsonb_build_object('externalRef', rec.external_ref, 'category', rec.category), r.id);
    if v_cap->>'status' in ('CAPTURED', 'RELEASED', 'DUPLICATE') then
      update public.whatsapp_usage_records
      set status = case when v_charge = 0 then 'FREE' else 'CHARGED' end, charge_micros = v_charge,
          ledger_id = nullif(v_cap->>'ledgerId', '')::uuid, pricing_rule_id = coalesce(r.id, pricing_rule_id)
      where id = rec.id;
      return jsonb_build_object('status', 'CHARGED', 'recordId', rec.id, 'chargeMicros', v_charge::text);
    end if;
    -- The hold expired before the report arrived: fall through to a direct charge.
  end if;

  -- Delivered after its hold was released (late webhook): charge directly if the balance allows.
  select * into r from public.wallet_pricing_rules where id = rec.pricing_rule_id;
  if r.id is null then
    return jsonb_build_object('status', 'DUPLICATE', 'recordStatus', rec.status);
  end if;
  v_charge := coalesce(rec.hold_micros, public.wallet_charge_micros(r.per_unit_micros, 0, 0, r.markup_bps, r.discount_bps, 1, 0, 0));
  v_debit := public.wallet_debit(p_org, 'whatsapp', v_charge, 'wa:' || rec.id::text, 'whatsapp_usage', rec.id::text, r.id,
    'WhatsApp ' || replace(rec.event, '_', ' '), jsonb_build_object('externalRef', rec.external_ref, 'late', true));
  if v_debit->>'status' in ('CHARGED', 'DUPLICATE') then
    update public.whatsapp_usage_records
    set status = 'CHARGED', charge_micros = v_charge, ledger_id = (v_debit->>'ledgerId')::uuid
    where id = rec.id;
    return jsonb_build_object('status', 'CHARGED', 'recordId', rec.id, 'chargeMicros', v_charge::text, 'late', true);
  end if;
  update public.whatsapp_usage_records set reject_reason = 'late_delivery_' || lower(v_debit->>'status') where id = rec.id;
  return jsonb_build_object('status', 'UNPAID', 'recordId', rec.id, 'reason', v_debit->>'status');
end;
$$;

revoke all on function public.wallet_whatsapp_settle(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.wallet_whatsapp_settle(uuid, text, text, text, text, text) to service_role;
