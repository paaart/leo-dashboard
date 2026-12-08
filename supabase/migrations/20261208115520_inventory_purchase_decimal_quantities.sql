begin;

alter table public.inventory_purchases
  alter column quantity type numeric(14,3)
  using quantity::numeric;

commit;
