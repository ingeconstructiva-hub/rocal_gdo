-- Cinco requisiciones de prueba en la obra PRUEBAS.
--
-- Una por cada estado, para poder picar todos los botones antes de soltar
-- esto en una obra de verdad:
--
--   Ferretería           Por cotizar   -> es la única que deja editar
--   Cemento y agregados  Cotizada      -> sale en "Por enviar"
--   Acero                En camino     -> ya tiene fecha de envío
--   Eléctrico            A medias      -> llegó parte, deja recibir el resto
--   Plomería             Cerrada       -> llegó todo, ya no deja nada
--
-- Son cinco listas distintas, así que también aparece la fila de categorías,
-- y los renglones traen material real para probar el buscador: "varilla",
-- "cemento", "conduit", "electrico" sin acento.
--
-- Las dos semanas son la de hoy y la pasada, calculadas al correr: no hay
-- fechas escritas a mano que se vuelvan viejas la semana que entra.
--
-- Se une contra projects en vez de un (select ... limit 1): así no falla si
-- el nombre trae espacios. Si no hay obra PRUEBAS no inserta nada y el conteo
-- de hasta abajo sale en cero, que es la señal de que faltó eso.
--
-- Para borrarlas, la última línea comentada.

-- Las dos columnas de fecha, por si todavía no se corrió el otro archivo.
alter table public.requisiciones
  add column if not exists fecha_envio timestamptz,
  add column if not exists fecha_recepcion timestamptz;

-- ============ Las requisiciones y sus renglones ============
with
obra as (
  select id from public.projects where upper(name) like '%PRUEBA%'
),
semanas as (
  select
    date_trunc('week', current_date)::date as lunes,
    date_trunc('week', current_date)::date - 7 as lunes_pasado
),
-- La etiqueta se arma igual que en la app: lunes a sábado, día sin cero a la
-- izquierda y mes en español. Con el to_char de Postgres saldría en inglés
-- (DIC sería DEC) y la semana no empataría con las que ya hay.
meses as (
  select array['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'] as m
),
etiquetas as (
  select
    upper(
      to_char(s.lunes, 'FMDD') || ' ' || mm.m[extract(month from s.lunes)::int] || ' - ' ||
      to_char(s.lunes + 5, 'FMDD') || ' ' || mm.m[extract(month from s.lunes + 5)::int] ||
      ' ' || to_char(s.lunes + 5, 'YYYY')
    ) as esta,
    upper(
      to_char(s.lunes_pasado, 'FMDD') || ' ' || mm.m[extract(month from s.lunes_pasado)::int] || ' - ' ||
      to_char(s.lunes_pasado + 5, 'FMDD') || ' ' || mm.m[extract(month from s.lunes_pasado + 5)::int] ||
      ' ' || to_char(s.lunes_pasado + 5, 'YYYY')
    ) as pasada
  from semanas s cross join meses mm
),
nuevas as (
  insert into public.requisiciones (
    project_id, lista, semana, fecha_entrega, solicitante,
    observaciones, estado, fecha_envio, fecha_recepcion, is_active
  )
  select
    o.id,
    c.lista,
    case when c.semana_rel = 'esta' then e.esta else e.pasada end,
    current_date + c.dias_entrega,
    c.solicitante,
    c.observaciones,
    c.estado,
    -- Las horas se restan de ahora: así el envío siempre queda antes que la
    -- recepción, corra esto el lunes o el viernes.
    case when c.horas_envio is null then null
         else now() - make_interval(hours => c.horas_envio) end,
    case when c.horas_recibo is null then null
         else now() - make_interval(hours => c.horas_recibo) end,
    true
  from (values
    ('Ferretería', 'esta', 2, 'Ing Luis',
     'Lo que falta para terminar los registros del frente 2.',
     'cotizar', null::int, null::int),
    ('Cemento y agregados', 'esta', 3, 'Ing Luis',
     'Para la losa del lunes. Que llegue antes del colado.',
     'cotizada', null::int, null::int),
    ('Acero', 'esta', 1, 'Arq Santiago',
     'Confirmó el proveedor que sale hoy temprano.',
     'camino', 26, null::int),
    ('Eléctrico', 'pasada', -1, 'Arq Emmanuel',
     'Llegó el cable completo, el conduit vino incompleto.',
     'medias', 72, 20),
    ('Plomería', 'pasada', -3, 'Ing Luis',
     'Entregado completo en almacén.',
     'cerrada', 120, 96)
  ) as c(lista, semana_rel, dias_entrega, solicitante, observaciones, estado, horas_envio, horas_recibo)
  cross join obra o
  cross join etiquetas e
  returning id, lista
)
insert into public.requisicion_renglones (
  requisicion_id, numero, descripcion, cantidad, unidad, recibido, is_active
)
select n.id, r.numero, r.descripcion, r.cantidad, r.unidad, r.recibido, true
from nuevas n
join (values
  -- Ferretería: nada recibido, está por cotizar.
  ('Ferretería', 1, 'Registro telefónico de 56 × 56 × 13 cm, en lámina calibre 16 USG', 2::numeric, 'pza', 0::numeric),
  ('Ferretería', 2, 'Carretilla reforzada de 6 pies³ con llanta neumática', 3, 'pza', 0),
  ('Ferretería', 3, 'Cinta de aislar 3M Super 33+ de 19 mm × 20 m', 12, 'pza', 0),
  ('Ferretería', 4, 'Disco de corte de 7" para concreto', 6, 'pza', 0),

  ('Cemento y agregados', 1, 'Bulto de cemento gris CPC 30R de 50 kg', 120, 'bulto', 0),
  ('Cemento y agregados', 2, 'Arena de río cribada', 14, 'm³', 0),
  ('Cemento y agregados', 3, 'Grava de 3/4"', 10, 'm³', 0),

  ('Acero', 1, 'Varilla corrugada del #3 grado 42, tramo de 12 m', 60, 'pza', 0),
  ('Acero', 2, 'Varilla corrugada del #4 grado 42, tramo de 12 m', 40, 'pza', 0),
  ('Acero', 3, 'Alambre recocido calibre 18', 50, 'kg', 0),

  -- Eléctrico: el cable llegó completo, el conduit a medias, los apagadores
  -- no llegaron. Así la lista se ve "faltan 2" y el botón de recibir abre con
  -- lo que falta ya escrito.
  ('Eléctrico', 1, 'Cable THW calibre 12 negro, rollo de 100 m', 4, 'rollo', 4),
  ('Eléctrico', 2, 'Tubo conduit pared delgada de 1/2", tramo de 3 m', 30, 'pza', 18),
  ('Eléctrico', 3, 'Apagador sencillo blanco línea económica', 25, 'pza', 0),

  -- Plomería: todo recibido, por eso quedó cerrada.
  ('Plomería', 1, 'Tubo PVC sanitario de 4" × 6 m', 12, 'pza', 12),
  ('Plomería', 2, 'Codo PVC sanitario de 4" × 90°', 20, 'pza', 20),
  ('Plomería', 3, 'Pegamento para PVC de 500 ml', 4, 'bote', 4)
) as r(lista, numero, descripcion, cantidad, unidad, recibido)
  on r.lista = n.lista;

-- ============ Como quedo ============
select r.lista, r.semana, r.estado,
       r.fecha_envio, r.fecha_recepcion,
       count(g.id) as renglones,
       sum(case when g.recibido >= g.cantidad then 1 else 0 end) as completos
from public.requisiciones r
join public.projects p on p.id = r.project_id and upper(p.name) like '%PRUEBA%'
left join public.requisicion_renglones g on g.requisicion_id = r.id and g.is_active
where r.is_active
group by r.id, r.lista, r.semana, r.estado, r.fecha_envio, r.fecha_recepcion
order by r.estado, r.lista;

-- ============ Para borrarlas cuando ya no sirvan ============
-- Borra TODAS las requisiciones de PRUEBAS, no solo estas cinco. Los
-- renglones se van solos por el on delete cascade.
--
-- delete from public.requisiciones r
-- using public.projects p
-- where p.id = r.project_id and upper(p.name) like '%PRUEBA%';
