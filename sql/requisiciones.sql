-- Requisición semanal de materiales.
--
-- Es el documento que ya mandan los jueves: una lista por obra y por
-- proveedor, con su semana, su fecha de entrega y sus renglones. Dos tablas,
-- porque la carátula es una y los renglones son muchos, y cada renglón se
-- recibe por su cuenta.
--
-- Lo que NO está aquí, a propósito:
--
--   - Las cotizaciones. Son una tabla aparte y van cuando la pantalla las
--     capture; meterlas hoy sería adivinar columnas que nadie ha usado.
--   - Las listas propias (Plomería, Pintura…). Esas ya se guardan en
--     bitacora_categorias con modulo = 'requisiciones', que es lo que usa el
--     SelectorCategoria. No hace falta correr nada para eso.
--
-- Se puede correr dos veces sin romper nada: todo es "if not exists".

-- ============ La carátula ============
create table if not exists public.requisiciones (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,

  -- Ferretería, Cemento y agregados, Acero… Lo que en el papel dice "Lista:".
  lista text not null,

  -- "7 DIC - 12 DIC 2026". Texto y no un rango de fechas, para que sea la
  -- misma etiqueta que ya usan destajos y nómina y se puedan cruzar.
  semana text not null,

  -- Cuándo se ocupa en obra, que no es cuándo se pidió.
  fecha_entrega date,

  -- El nombre se congela al crearla. Si mañana esa persona corrige su nombre
  -- en el perfil, la requisición de hoy debe seguir diciendo lo que se firmó
  -- hoy; por eso va el texto además de created_by.
  solicitante text,

  observaciones text,

  -- borrador · enviada · cotizada · comprada · recibida_parcial · cerrada
  estado text not null default 'borrador',

  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),

  -- El residente desactiva, admin y oficina borran de verdad: mismo criterio
  -- que el resto de las tablas de obra.
  is_active boolean not null default true
);

create index if not exists requisiciones_por_obra
  on public.requisiciones (project_id, created_at desc);

-- Para la pantalla de "traer los de la semana pasada", que busca la última
-- lista de ese mismo tipo en esa obra.
create index if not exists requisiciones_por_lista
  on public.requisiciones (project_id, lista, created_at desc);

-- A propósito NO hay único por (obra, lista, semana): a media semana puede
-- salir un pedido urgente de ferretería y sería una segunda lista legítima.

-- ============ Los renglones ============
create table if not exists public.requisicion_renglones (
  id uuid primary key default gen_random_uuid(),
  requisicion_id uuid not null
    references public.requisiciones(id) on delete cascade,

  -- El consecutivo que sale impreso en la columna "No.".
  numero int not null default 1,

  -- Texto largo y libre: "Registro telefónico de 56 × 56 × 13 cm, en lámina
  -- calibre 16 USG". La medida exacta es lo que evita que llegue otra cosa.
  descripcion text not null,

  -- Numérica y no entera: hay renglones en m³ y en toneladas.
  cantidad numeric not null,
  unidad text not null default 'pza',

  -- Lo que ya llegó. Se va sumando con cada entrega; la diferencia contra
  -- cantidad es lo que sigue debiendo el proveedor.
  recibido numeric not null default 0,

  created_at timestamptz not null default now(),
  is_active boolean not null default true
);

create index if not exists renglones_por_requisicion
  on public.requisicion_renglones (requisicion_id, numero);

-- ============ Permisos ============
alter table public.requisiciones enable row level security;
alter table public.requisicion_renglones enable row level security;

-- Mismo criterio que bitácora, asistencia y gastos: quien tiene acceso a la
-- obra puede leer y escribir sus requisiciones.
drop policy if exists requisiciones_acceso on public.requisiciones;
create policy requisiciones_acceso
  on public.requisiciones
  for all
  using (has_project_access(project_id))
  with check (has_project_access(project_id));

-- El renglón no guarda la obra: la hereda de su requisición. Cuesta una
-- subconsulta por renglón, pero así no puede quedar un renglón apuntando a
-- una obra distinta de la de su carátula.
drop policy if exists renglones_acceso on public.requisicion_renglones;
create policy renglones_acceso
  on public.requisicion_renglones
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
select table_name, count(*) as columnas
from information_schema.columns
where table_schema = 'public'
  and table_name in ('requisiciones', 'requisicion_renglones')
group by table_name
order by table_name;

select tablename, policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('requisiciones', 'requisicion_renglones')
order by tablename;
