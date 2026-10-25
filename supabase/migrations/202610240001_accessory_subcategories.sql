-- Nuevas opciones de Accesorios. No borra ni reclasifica productos existentes.
begin;

do $$
begin
  if not exists (
    select 1 from public.product_categories
    where slug = 'accesorios' and archived_at is null
  ) then
    raise exception 'No se encontro la categoria Accesorios activa en el catalogo';
  end if;
end;
$$;

insert into public.product_subcategories (category_id, name, slug, active, sort_order)
select c.id, s.name, s.slug, true, s.sort_order
from public.product_categories c
cross join (values
  ('Mochilas', 'mochilas', 50),
  ('Morrales', 'morrales', 60),
  ('Bolsos', 'bolsos', 70)
) as s(name, slug, sort_order)
where c.slug = 'accesorios' and c.archived_at is null
on conflict (category_id, slug) do update
set name = excluded.name, active = true, archived_at = null,
    sort_order = excluded.sort_order, updated_at = now();

-- Si una etiqueta vieja todavia esta en uso, se conserva para poder editar
-- ese producto sin romper la validacion del RPC. La app la oculta en nuevas cargas.
update public.product_subcategories s
set active = false, updated_at = now()
from public.product_categories c
where c.id = s.category_id and c.slug = 'accesorios'
  and s.slug in ('bijouterie', 'lentes')
  and not exists (
    select 1 from public.products p
    where p.subcategory_id = s.id and p.archived_at is null
  );

notify pgrst, 'reload schema';
commit;
