-- Agrega Ojotas sin modificar productos ni renumerar categorias existentes.
begin;

do $$
declare
  v_category_id uuid;
  v_code text;
begin
  select id, nullif(trim(code), '') into v_category_id, v_code
  from public.product_categories where slug = 'ojotas';

  -- Una categoria agregada manualmente conserva su prefijo y su ID.
  -- Para una nueva, no reutilizar F si ya identifica otra categoria o sus productos.
  if v_code is null and (
    exists (select 1 from public.product_categories
      where id is distinct from v_category_id and upper(trim(code)) = 'F')
    or exists (select 1 from public.products
      where category_id is distinct from v_category_id and upper(sku) ~ '^F[0-9]+$')
  ) then
    raise exception 'El prefijo F ya esta en uso. Elegir otro antes de agregar Ojotas.';
  end if;
end;
$$;

insert into public.product_categories (name, slug, code, active, sort_order)
values ('Ojotas', 'ojotas', 'F', true, 100)
on conflict (slug) do update
set name = excluded.name,
    code = coalesce(nullif(trim(product_categories.code), ''), excluded.code),
    active = true, archived_at = null, updated_at = now();

insert into public.product_subcategories (category_id, name, slug, active, sort_order)
select c.id, s.name, s.slug, true, s.sort_order
from public.product_categories c
cross join (values
  ('Deportivo', 'deportivo', 10),
  ('Urbano', 'urbano', 20)
) as s(name, slug, sort_order)
where c.slug = 'ojotas'
on conflict (category_id, slug) do update
set name = excluded.name, active = true, archived_at = null,
    sort_order = excluded.sort_order, updated_at = now();

notify pgrst, 'reload schema';
commit;
