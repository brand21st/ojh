-- Order lists look up items and parcels by order_id alone, which the (organization_id, order_id)
-- indexes cannot serve: each order scanned a whole index and long lists hit the 8 s limit.
-- Built CONCURRENTLY on production on 2026-12-25, so this is a no-op there.
create index if not exists shipments_order_id_idx on public.shipments (order_id);
create index if not exists order_line_items_order_id_idx on public.order_line_items (order_id);
