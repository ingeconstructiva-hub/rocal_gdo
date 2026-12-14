-- Cuándo se mandó y cuándo llegó.
--
-- La requisición ya decía en qué estado está, pero no desde cuándo. Eso es
-- justo lo que se pregunta cuando algo se atora: "¿cuándo la mandaron?",
-- "¿cuánto tardó en llegar?". El estado se sobreescribe; la fecha no.
--
-- Son timestamptz y no date: entre que oficina avisa en la mañana y el
-- material llega en la tarde cabe el mismo día, y con date eso se ve como
-- cero días.
--
-- fecha_recepcion es la de la ÚLTIMA entrega. Si una lista llega en dos
-- vueltas, se mueve con la segunda: es la fecha en que por fin se completó.
--
-- Se puede correr dos veces: todo es "if not exists".

alter table public.requisiciones
  add column if not exists fecha_envio timestamptz,
  add column if not exists fecha_recepcion timestamptz;

-- Las que ya están marcadas de antes no tienen fecha y no hay de dónde
-- sacarla: se quedan vacías y la pantalla no muestra nada, que es más honesto
-- que inventarles la fecha en que se creó el registro.

-- ============ Como quedo ============
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'requisiciones'
  and column_name in ('fecha_envio', 'fecha_recepcion')
order by column_name;
