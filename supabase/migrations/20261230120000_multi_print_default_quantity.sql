-- Org default for Multi print "how many on a page". Independent of packing template JSON.

alter table public.label_templates
  add column if not exists multi_print_default_quantity integer not null default 2;

alter table public.label_templates
  drop constraint if exists label_templates_multi_print_default_quantity_chk;

alter table public.label_templates
  add constraint label_templates_multi_print_default_quantity_chk
  check (multi_print_default_quantity >= 1 and multi_print_default_quantity <= 100);

comment on column public.label_templates.multi_print_default_quantity is
  'Default labels-per-page quantity for Multi print. Paper stays session-local.';
