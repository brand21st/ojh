-- One AI Instagram reply costs a workspace that pays from its wallet a flat Rs 0.20: the price of one
-- AI credit, whatever the reply's length. Additive. Apply BEFORE deploying the code.
do $$
begin
  if to_regclass('public.wallet_pricing_rules') is null then
    return;
  end if;
  insert into public.wallet_pricing_rules (
    service, ai_feature, per_unit_micros, per_1k_input_tokens_micros, per_1k_output_tokens_micros,
    markup_bps, discount_bps, effective_from, note
  )
  select 'ai', 'instagram_reply', 200000, 0, 0, 0, 0, '2026-01-01T00:00:00Z', 'Flat price per AI Instagram reply'
  where not exists (
    select 1 from public.wallet_pricing_rules
     where service = 'ai' and organization_id is null and ai_feature = 'instagram_reply'
       and ai_model = '*' and provider = '*'
  );
end;
$$;
