-- La compra de una requisición, y el candado de que no se compra sin firma.
--
-- El flujo que se decidió: el residente pide, oficina cotiza, los gerentes
-- firman, y HASTA ENTONCES oficina compra y manda. La firma controla el
-- dinero, no lo ratifica después de gastado.
--
-- La compra no se guarda aquí: se guarda donde ya vive el dinero, en
-- 'gastos_generales', que es el único de los tres módulos que trae proveedor,
-- número de cotización y foto del comprobante. Aquí solo queda el hilo que
-- une la requisición con su gasto.
--
-- POR QUÉ EL HILO Y NO UNA COPIA DEL IMPORTE: cada peso se escribe en un solo
-- módulo. Guardar el monto también en la requisición sería el mismo peso en
-- dos lados, y dos copias se contradicen en cuanto alguien corrija una. Si se
-- quiere saber cuánto costó, se lee el gasto.
--
-- Se puede correr dos veces sin romper nada.

-- ============ Las columnas ============
alter table public.requisiciones
  -- El gasto que nació de esta requisición. Es la prueba de que ya se compró.
  add column if not exists gasto_id uuid references public.gastos_generales(id),

  -- Cuándo se registró la compra, y quién la registró.
  add column if not exists fecha_compra timestamptz,
  add column if not exists comprada_por uuid references public.profiles(id);

-- Un gasto no puede colgar de dos requisiciones: sería el mismo peso contado
-- dos veces, que es el error que ya costó rehacer la carga de 2026.
create unique index if not exists requisiciones_un_gasto
  on public.requisiciones (gasto_id)
  where gasto_id is not null;

-- ============ El guardián ============
--
-- Se reescribe entero el de la aprobación: ahora cuida también la compra. Es
-- la misma función, así que correr este archivo la deja al día aunque ya se
-- haya corrido sql/requisicion_aprobacion.sql.
create or replace function public.requisiciones_guardia_aprobacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  rol_actual text;
begin
  -- ¿Se está tocando la aprobación en este update?
  if new.fecha_aprobacion is distinct from old.fecha_aprobacion
     or new.firma_url is distinct from old.firma_url
     or new.aprobada_por is distinct from old.aprobada_por then

    -- Lo ya firmado es inmutable. Si hubo un error, se cancela la requisición
    -- y se levanta otra: corregir una firma no deja rastro de que se corrigió.
    if old.fecha_aprobacion is not null then
      raise exception 'Esta requisición ya está aprobada y la firma no se puede cambiar.';
    end if;

    -- El rol se lee con ->> y no con p.rol directo porque en esta base la
    -- columna se llama 'rol' en unas instalaciones y 'role' en otras; la app
    -- hace exactamente lo mismo al cargar el perfil. Con ->> una columna que
    -- no existe devuelve nulo en vez de reventar la función.
    select coalesce(to_jsonb(p) ->> 'rol', to_jsonb(p) ->> 'role')
      into rol_actual
      from public.profiles p
     where p.id = auth.uid();

    if coalesce(rol_actual, 'residente') not in ('admin', 'oficina') then
      raise exception 'Solo quien está arriba del residente puede aprobar una requisición.';
    end if;

    -- Firma quien tiene la sesión abierta, diga lo que diga la pantalla.
    new.aprobada_por := auth.uid();
    new.aprobada_rol := rol_actual;
  end if;

  -- ¿Se está registrando la compra?
  if new.gasto_id is distinct from old.gasto_id
     or new.fecha_compra is distinct from old.fecha_compra then

    -- Esto es el candado que se pidió: no se compra sin firma.
    if new.fecha_aprobacion is null then
      raise exception 'No se puede registrar la compra: la requisición no está aprobada.';
    end if;

    -- La compra tampoco se reescribe. Si el gasto quedó mal, se corrige en
    -- Gastos Generales, que es donde vive; volver a comprar desde aquí
    -- dejaría dos gastos vivos por la misma lista.
    if old.gasto_id is not null then
      raise exception 'Esta requisición ya tiene su compra registrada.';
    end if;

    new.comprada_por := auth.uid();
  end if;

  -- No sale material sin autorización. Solo se vigila el paso a 'camino', que
  -- es el que depende de una decisión; 'medias' y 'cerrada' no se traban nunca,
  -- porque el material que ya llegó, llegó, y eso hay que poder registrarlo
  -- aunque la lista traiga el papeleo mal hecho.
  --
  -- Mandar NO exige que la compra esté registrada. La firma es el control; el
  -- gasto es contabilidad, y trabar el aviso de que salió el camión por un
  -- registro pendiente castigaría al residente por un olvido de oficina.
  if new.estado = 'camino'
     and old.estado is distinct from 'camino'
     and new.fecha_aprobacion is null then
    raise exception 'La requisición no está aprobada: no se puede marcar como enviada.';
  end if;

  return new;
end;
$$;

drop trigger if exists requisiciones_guardia_aprobacion on public.requisiciones;
create trigger requisiciones_guardia_aprobacion
  before update on public.requisiciones
  for each row
  execute function public.requisiciones_guardia_aprobacion();

-- ============ Como quedo ============
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'requisiciones'
  and column_name in ('gasto_id', 'fecha_compra', 'comprada_por')
order by ordinal_position;

select indexname
from pg_indexes
where schemaname = 'public'
  and tablename = 'requisiciones'
  and indexname = 'requisiciones_un_gasto';
