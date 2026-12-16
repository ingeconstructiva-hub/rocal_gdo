-- Cotizaciones de una requisición.
--
-- Es el paso que faltaba entre levantar la lista y comprarla: oficina pide
-- precio a dos o tres proveedores, los anota aquí, y elige uno. Hasta hoy eso
-- vivía en WhatsApp y en la cabeza de quien cotizó.
--
-- Una fila por proveedor, no por renglón. Se decidió así porque el proveedor
-- cotiza la lista completa o no cotiza: nadie pide precio de un solo clavo, y
-- guardar renglón por renglón obligaría a capturar treinta precios para una
-- decisión que se toma viendo tres totales.
--
-- Por eso 'renglones_cotizados' es un número y no una relación: sirve para
-- cachar al proveedor que cotizó 9 de 12 renglones y por eso salió más barato.
-- Es el error que más caro sale al comparar totales a ojo.
--
-- Se puede correr dos veces sin romper nada: todo es "if not exists".

create table if not exists public.requisicion_cotizaciones (
  id uuid primary key default gen_random_uuid(),
  requisicion_id uuid not null
    references public.requisiciones(id) on delete cascade,

  proveedor text not null,

  -- Numérico, no texto: se compara y se suma. El formato con comas es cosa de
  -- la pantalla, no de la base.
  total numeric not null,

  -- Cuántos de los renglones de la lista alcanzó a cotizar este proveedor.
  renglones_cotizados int,

  -- La que se escogió. Solo puede haber una viva por requisición, y lo cuida
  -- el índice de más abajo, no la pantalla.
  elegida boolean not null default false,

  -- "Entrega el martes", "no maneja varilla del 3". Lo que explica por qué se
  -- escogió una que no era la más barata.
  notas text,

  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  is_active boolean not null default true
);

create index if not exists cotizaciones_por_requisicion
  on public.requisicion_cotizaciones (requisicion_id, created_at);

-- Una sola elegida por requisición. Va como índice y no como regla de la app
-- porque dos personas en oficina pueden elegir al mismo tiempo desde dos
-- teléfonos, y ahí la pantalla no alcanza a cuidarlo.
create unique index if not exists cotizaciones_una_elegida
  on public.requisicion_cotizaciones (requisicion_id)
  where elegida and is_active;

-- ============ Permisos ============
alter table public.requisicion_cotizaciones enable row level security;

-- La cotización no guarda la obra: la hereda de su requisición, igual que los
-- renglones. Así no puede quedar apuntando a una obra distinta de su carátula.
drop policy if exists cotizaciones_acceso on public.requisicion_cotizaciones;
create policy cotizaciones_acceso
  on public.requisicion_cotizaciones
  for all
  using (
    exists (
      select 1 from public.requisiciones r
      where r.id = requisicion_id and has_project_access(r.project_id)
    )
  )
  with check (
    exists (
      select 1 from public.requisiciones r
      where r.id = requisicion_id and has_project_access(r.project_id)
    )
  );

-- ============ Como quedo ============
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'requisicion_cotizaciones'
order by ordinal_position;

select policyname, cmd
from pg_policies
where schemaname = 'public' and tablename = 'requisicion_cotizaciones';
