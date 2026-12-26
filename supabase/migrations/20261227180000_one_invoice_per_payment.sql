-- The browser and Razorpay can report the same payment at the same moment, and each report wrote its
-- own invoice. An invoice now names the payment it is for, and a payment can have only one.

-- Link the invoices already written. If a payment has several, only the first is linked and the
-- others stay as they are: nothing is deleted here.
with matched as (
  select i.id as invoice_id, p.id as payment_id,
    row_number() over (partition by p.id order by i.created_at, i.id) as place
  from public.invoices i
  join public.payments p
    on p.organization_id = i.organization_id
   and i.razorpay_invoice_id in (p.razorpay_payment_id, p.razorpay_invoice_id)
  where i.payment_id is null
    and not exists (select 1 from public.invoices linked where linked.payment_id = p.id)
)
update public.invoices i
set payment_id = matched.payment_id
from matched
where matched.invoice_id = i.id
  and matched.place = 1;

create unique index if not exists invoices_payment_id_uidx on public.invoices (payment_id);
