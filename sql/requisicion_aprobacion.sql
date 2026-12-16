-- Firma de aprobación de una requisición.
--
-- Es el candado que faltaba: hoy oficina puede mandar material sin que nadie
-- de arriba lo autorice, y la autorización se da de palabra. Aquí queda
-- firmada, con nombre, rol, hora y un folio de auditoría.
--
-- Quién puede firmar: todo el que esté arriba del residente, o sea los roles
-- 'admin' y 'oficina'. El residente levanta la lista, no la autoriza.
--
-- Por qué va en la base y no solo en la pantalla: esconder el botón no impide
-- nada. Cualquiera con la sesión abierta puede escribir estado='camino' desde
-- la consola del navegador. El guardián de abajo es lo que de verdad lo traba.
--
-- No se usa una tabla aparte: la aprobación es una sola por requisición y no
-- tiene historia. Son seis columnas en la carátula, igual que el resguardo
-- guarda su firma en el renglón de la herramienta.
--
-- Se puede correr dos veces sin romper nada.

-- ============ Las columnas ============
alter table public.requisiciones
  -- Quién firmó. La pone el guardián con auth.uid(), nunca la pantalla: si no,
  -- bastaría con mandar el id de otro para firmar en su nombre.
  add column if not exists aprobada_por uuid references public.profiles(id),

  -- El nombre y el rol se congelan al firmar. Si mañana esa persona cambia de
  -- puesto o se va de la empresa, el documento tiene que seguir diciendo quién
  -- autorizó ese día. Es lo mismo que hace el resguardo con 'asignado_a'.
  add column if not exists aprobada_nombre text,
  add column if not exists aprobada_rol text,

  -- El trazo, en el bucket privado 'identificaciones', carpeta 'firmas'.
  add column if not exists firma_url text,

  -- Folio de auditoría, como el de la responsiva: sirve para referirse a esta
  -- aprobación en un papel impreso.
  add column if not exists token_firma text,

  -- Cuándo. Es también la bandera de "está aprobada": si esto es nulo, no lo
  -- está, y el guardián no deja mandar el material.
  add column if not exists fecha_aprobacion timestamptz;

-- ============ El guardián ============
--
-- Hace tres cosas, y las tres tienen que estar aquí y no en la app:
--   1. Solo admin u oficina pueden firmar.
--   2. Una aprobación no se reescribe ni se borra.
--   3. Sin aprobación no se puede marcar como enviada.
--
-- Va como trigger y no como política de RLS porque RLS no puede comparar el
-- renglón nuevo contra el viejo, y las tres reglas necesitan esa comparación.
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

  -- No sale material sin autorización. Solo se vigila el paso a 'camino', que
  -- es el que depende de una decisión; 'medias' y 'cerrada' no se traban nunca,
  -- porque el material que ya llegó, llegó, y eso hay que poder registrarlo
  -- aunque la lista traiga el papeleo mal hecho.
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
  and column_name in (
    'aprobada_por', 'aprobada_nombre', 'aprobada_rol',
    'firma_url', 'token_firma', 'fecha_aprobacion'
  )
order by ordinal_position;

select tgname, tgenabled
from pg_trigger
where tgrelid = 'public.requisiciones'::regclass
  and not tgisinternal;
