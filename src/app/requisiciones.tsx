/* Requisición semanal de materiales.
 *
 * El formato sale del documento que ya mandan los jueves: una lista por obra
 * y por proveedor, con su semana, su fecha de entrega y sus renglones de
 * descripción, cantidad y unidad.
 *
 * Guarda en dos tablas: la carátula en 'requisiciones' y sus renglones en
 * 'requisicion_renglones'. Correr sql/requisiciones.sql antes de repartir
 * esta versión; sin las tablas, levantar una lista truena.
 *
 * Las cotizaciones viven en 'requisicion_cotizaciones': correr también
 * sql/requisicion_cotizaciones.sql, o la pantalla abre pero cotizar truena.
 *
 * La firma de aprobación necesita sql/requisicion_aprobacion.sql, y la compra
 * sql/requisicion_compra.sql. Ese segundo archivo trae el guardián que de
 * verdad traba las dos cosas: esconder un botón no impide que alguien escriba
 * estado='camino' desde la consola del navegador.
 *
 * El flujo completo: el residente pide, oficina cotiza, los gerentes firman,
 * y HASTA ENTONCES oficina compra y manda. La firma va antes de la compra, no
 * después: así controla el dinero en vez de enterarse de él.
 *
 * El dinero no se guarda aquí. La compra se escribe en 'gastos_generales',
 * que es donde vive el dinero de la obra, y aquí sólo queda 'gasto_id', el
 * hilo que lo señala. Cada peso se escribe en un solo módulo.
 *
 * Levantar y editar listas sí funciona sin señal, por la bandeja de salida.
 * Cotizar, aprobar y comprar no: son trabajo de oficina, con el proveedor al
 * teléfono, y los botones no aparecen sin internet.
 */

import { Feather } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Firma, FirmaRef } from '../components/Firma';
import { SelectorCategoria } from '../components/SelectorCategoria';
import { SelectorFecha } from '../components/SelectorFecha';
import { pedirEmpresa } from '../components/SelectorEmpresa';
import { SkeletonLista } from '../components/Skeleton';
import { useProject } from '../context/ProjectContext';
import { useUser } from '../context/UserContext';
import { Aviso } from '../lib/aviso';
import { BANDEJAS, guardarEnBandeja, leerBandeja, reemplazarBandeja } from '../lib/bandeja';
import { mensajeDeError } from '../lib/errores';
import { exportarReporte } from '../lib/exportar';
import { regresar } from '../lib/navegar';
import { inicioDeSemana, rangoSemana } from '../lib/nomina';
import { subirArchivo } from '../lib/subidas';
import { supabase } from '../lib/supabase';
import { firmarCampos } from '../lib/urlsFirmadas';

/* "2026-12-18" se lee como medianoche UTC y en México se corre al día
 * anterior, así que la fecha se arma a mano para que diga el día que dice. */
const comoTexto = (iso: string) => {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!partes) return iso;
  return new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]))
    .toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
};

/* Las de envío y recepción sí traen hora: entre que oficina avisa y el
 * material llega puede ser el mismo día, y "18 de diciembre" en las dos
 * líneas no dice nada. Esta sí es un instante real, así que se deja que el
 * teléfono la pase a la hora de aquí. */
const comoFechaHora = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('es-MX', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
};

/* La de la firma lleva año: comoFechaHora lo omite porque en pantalla se está
 * viendo la semana en curso, pero un papel firmado se guarda años y "14 de
 * enero" sin año no sirve para nada. */
const comoFechaFirma = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('es-MX', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

/* Los estados por los que pasa una lista. El color es el mismo criterio que
 * en el resto de la app: ámbar lo que espera a alguien, verde lo cerrado. */
const ESTADOS = {
  cotizar: { etiqueta: 'Por cotizar', color: '#B45309', fondo: '#FEF3C7' },
  cotizada: { etiqueta: 'Cotizada', color: '#1D4ED8', fondo: '#DBEAFE' },
  aprobada: { etiqueta: 'Aprobada', color: '#1D4ED8', fondo: '#DBEAFE' },
  comprada: { etiqueta: 'Comprada', color: '#1D4ED8', fondo: '#DBEAFE' },
  camino: { etiqueta: 'En camino', color: '#1D4ED8', fondo: '#DBEAFE' },
  medias: { etiqueta: 'A medias', color: '#B45309', fondo: '#FEF3C7' },
  cerrada: { etiqueta: 'Cerrada', color: '#047857', fondo: '#D1FAE5' },
} as const;

type Estado = keyof typeof ESTADOS;

/* Quién puede firmar la aprobación: todo el que esté arriba del residente.
 *
 * El residente levanta la lista; autorizarla es de gerencia. Si mañana se
 * quiere que SOLO el administrador firme, se quita 'oficina' de aquí y de
 * sql/requisicion_aprobacion.sql, que es donde está el candado de verdad.
 * Los dos lados tienen que decir lo mismo. */
const ROLES_QUE_APRUEBAN = ['admin', 'oficina'];

type Renglon = {
  /** El de la base. Vacío en los renglones que todavía no se guardan. */
  id?: string;
  descripcion: string;
  cantidad: number;
  unidad: string;
  recibido?: number;
};

type Lista = {
  id: string;
  lista: string;
  semana: string;
  entrega: string;
  solicitante: string;
  observaciones: string;
  /** Cuándo avisó oficina que ya iba. Vacío mientras no se haya mandado. */
  envio: string;
  /** La última entrega. Vacío mientras no haya llegado nada. */
  recepcion: string;
  estado: Estado;
  /** Se levantó sin señal y sigue esperando en la bandeja de salida. */
  pendiente?: boolean;
  renglones: Renglon[];
  cotizaciones?: Cotizacion[];
  /** Vacío mientras nadie la haya autorizado. */
  aprobacion?: Aprobacion;
  /** Vacío mientras no se haya registrado la compra. */
  compra?: Compra;
};

/* El hilo que une la requisición con su gasto.
 *
 * El importe NO vive aquí: vive en el gasto, en Gastos Generales. Guardarlo
 * también en la requisición sería el mismo peso escrito dos veces, y dos
 * copias se contradicen en cuanto alguien corrija una. */
type Compra = {
  gastoId: string;
  /** Tal como la guardó la base, en ISO. */
  fecha: string;
};

/* La firma de quien autorizó la compra.
 *
 * El nombre y el rol vienen congelados de la base y no del perfil de quien
 * mira la pantalla: si esa persona cambia de puesto o se va, el papel tiene
 * que seguir diciendo quién autorizó ese día. */
type Aprobacion = {
  nombre: string;
  rol: string;
  /** Tal como la guardó la base, en ISO. */
  fecha: string;
  /** Folio de auditoría, para referirse a esta aprobación en papel. */
  token: string;
  /** Ya firmada: el bucket es privado y una dirección pelona no carga. */
  firmaUrl: string | null;
};

/* Lo que cotizó un proveedor para esta lista. Una por proveedor: nadie pide
 * precio de un solo renglón. */
type Cotizacion = {
  id: string;
  proveedor: string;
  total: number;
  /** Cuántos renglones alcanzó a cotizar. Sirve para cachar al que salió
   *  barato porque cotizó 9 de 12. */
  cotizados?: number | null;
  elegida: boolean;
  notas?: string;
};

/* Mismo formato de pesos que caja chica, destajos y nómina. */
const comoPesos = (n: number) =>
  '$' + n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* Datos de muestra. Salen de la requisición de Ferretería del 7 al 12 de
 * diciembre, para que se reconozca el papel que ya usan. */
/* Sin acentos y en minusculas: quien escribe "electrico" con prisa tiene que
 * encontrar "eléctrico". */
const plano = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const FILTROS = [
  { clave: 'todas', etiqueta: 'Todas' },
  /* "Por enviar" y "Enviadas" parten la lista por lo único que se pregunta a
   * media semana: cuáles siguen esperando a oficina y cuáles ya salieron. Una
   * enviada a medias sigue contando como enviada: ya se mandó. */
  { clave: 'por_enviar', etiqueta: 'Por enviar' },
  { clave: 'enviadas', etiqueta: 'Enviadas' },
  { clave: 'cerrada', etiqueta: 'Cerradas' },
] as const;

/* Las de fabrica. Las que invente la obra las guarda el SelectorCategoria,
 * el mismo que usan bitacora y documentos: viven en la base y por obra, asi
 * que residente y oficina ven la misma lista. */
const LISTAS_DE_FABRICA = ['Ferretería', 'Cemento y agregados', 'Acero', 'Eléctrico'];

/* Desplegable para filtrar. No es el SelectorCategoria de bitácora porque ese
 * guarda categorías en la base y ofrece "Agregar otra"; aquí sólo se escoge
 * entre lo que ya hay. Se ve igual a propósito.
 *
 * El menú va encima de las requisiciones, no las empuja hacia abajo: con dos
 * desplegables abriéndose en fila, empujar movería la lista cada vez. */
function Desplegable({
  rotulo,
  valor,
  opciones,
  alCambiar,
}: {
  rotulo: string;
  valor: string;
  opciones: { clave: string; etiqueta: string }[];
  alCambiar: (clave: string) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const actual = opciones.find((o) => o.clave === valor);

  return (
    <View style={[{ flex: 1 }, abierto && { zIndex: 30 }]}>
      <TouchableOpacity
        style={[estilos.desplegable, abierto && estilos.desplegableAbierto]}
        onPress={() => setAbierto(!abierto)}
        activeOpacity={0.7}
      >
        <View style={{ flex: 1 }}>
          <Text style={estilos.desplegableRotulo}>{rotulo}</Text>
          <Text style={estilos.desplegableValor} numberOfLines={1}>
            {actual?.etiqueta || opciones[0]?.etiqueta || ''}
          </Text>
        </View>
        <Feather name={abierto ? 'chevron-up' : 'chevron-down'} size={18} color="#64748B" />
      </TouchableOpacity>

      {abierto ? (
        <View style={estilos.menu}>
          {/* Se corre por dentro: una obra con quince listas taparía toda la
              pantalla con el menú abierto. */}
          <ScrollView style={{ maxHeight: 230 }} showsVerticalScrollIndicator={false}>
            {opciones.map((o) => (
              <TouchableOpacity
                key={o.clave}
                style={[estilos.menuRenglon, valor === o.clave && estilos.menuRenglonActivo]}
                onPress={() => {
                  alCambiar(o.clave);
                  setAbierto(false);
                }}
              >
                <Text
                  style={[estilos.menuTexto, valor === o.clave && estilos.menuTextoActivo]}
                  numberOfLines={1}
                >
                  {o.etiqueta}
                </Text>
                {valor === o.clave ? <Feather name="check" size={15} color="#2563EB" /> : null}
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

export default function RequisicionesScreen() {
  const { activeProject, isOffline } = useProject();
  const { profile } = useUser();

  const [listasObra, setListasObra] = useState<Lista[]>([]);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);

  const [filtro, setFiltro] = useState<string>('todas');
  /* La categoría es la lista: Ferretería, Acero, Cemento. Se filtra aparte del
   * estado porque son preguntas distintas: "qué falta por mandar" no es lo
   * mismo que "qué le hemos pedido a la ferretería". */
  const [categoria, setCategoria] = useState<string>('todas');
  const [busqueda, setBusqueda] = useState('');
  const [abierta, setAbierta] = useState<Lista | null>(null);
  const [nueva, setNueva] = useState(false);
  /* Cuál requisición se está editando. null = se está levantando una nueva. */
  const [editandoLista, setEditandoLista] = useState<Lista | null>(null);

  /* La entrega que se está registrando, y cuánto llegó de cada renglón. Se
   * teclea como texto para poder dejarlo vacío mientras se cuenta. */
  const [recibiendo, setRecibiendo] = useState<Lista | null>(null);
  const [llegaron, setLlegaron] = useState<Record<number, string>>({});

  /* La captura de cotizaciones. Es de oficina y necesita señal: cotizar se
   * hace en escritorio con el proveedor al teléfono, no en la obra. */
  const [cotizando, setCotizando] = useState<Lista | null>(null);
  const [proveedor, setProveedor] = useState('');
  const [totalCotiza, setTotalCotiza] = useState('');
  const [cotizados, setCotizados] = useState('');
  const [notasCotiza, setNotasCotiza] = useState('');

  /* La lista que se está autorizando, y el recuadro donde se firma. El trazo
   * no se guarda en estado: la librería lo entrega por onOK al tocar el botón
   * de firmar, y de ahí se va derecho a subir. */
  const [aprobando, setAprobando] = useState<Lista | null>(null);
  const firmaRef = useRef<FirmaRef>(null);

  // Campos del formulario nuevo. Viven aquí y se van al cerrar: no se suben.
  const [listaElegida, setListaElegida] = useState(LISTAS_DE_FABRICA[0]);
  const [entrega, setEntrega] = useState<Date | null>(null);
  const [observaciones, setObservaciones] = useState('');

  /* Los renglones de la lista que se está armando. Viven aquí y se van al
   * cerrar: esta pantalla todavía no sube nada. */
  const [renglones, setRenglones] = useState<Renglon[]>([]);
  const [agregando, setAgregando] = useState(false);
  /* Cuál renglón se está editando. null = ninguno, y entonces el formulario
   * de abajo sirve para agregar uno nuevo. */
  const [editando, setEditando] = useState<number | null>(null);
  const [desc, setDesc] = useState('');
  const [cant, setCant] = useState('');
  const [uni, setUni] = useState('pza');

  /* Lo ya pedido en la obra, para sugerirlo al escribir. Es lo que evita
   * volver a teclear "Registro telefónico de 56 × 56 × 13 cm, en lámina
   * calibre 16 USG" cada semana, que es el trabajo que de verdad cuesta. */
  const CATALOGO = useMemo(() => {
    const vistos = new Map<string, { descripcion: string; unidad: string }>();
    for (const l of listasObra) {
      for (const r of l.renglones) {
        const llave = r.descripcion.toLowerCase();
        if (!vistos.has(llave)) vistos.set(llave, { descripcion: r.descripcion, unidad: r.unidad });
      }
    }
    return [...vistos.values()];
  }, [listasObra]);

  /* Se sugiere mientras escribe, y solo lo que no esté ya en la lista: ofrecer
   * algo que ya agregó es ruido. */
  const sugerencias =
    desc.trim().length < 2
      ? []
      : CATALOGO.filter(
          (c) =>
            plano(c.descripcion).includes(plano(desc.trim())) &&
            !renglones.some((r, i) => r.descripcion === c.descripcion && i !== editando)
        ).slice(0, 4);

  /* Las dos tablas se leen de un golpe: primero las carátulas de la obra y
   * luego todos sus renglones en una sola consulta, que se reparten en
   * memoria. Una consulta por lista dejaría la pantalla pidiendo quince
   * cosas al abrir. */
  const cargar = useCallback(async () => {
    const pid = activeProject?.id;
    if (!pid) {
      setCargando(false);
      return;
    }

    /* Lo que se levantó sin señal va primero: es lo más nuevo y es lo que más
     * duda genera ("¿sí se guardó?"). Se queda a la vista hasta que suba. */
    const pendientes: Lista[] = (await leerBandeja(BANDEJAS.requisiciones))
      .filter((p: any) => p?.caratula?.project_id === pid)
      .map((p: any) => ({
        id: p.caratula.id,
        lista: p.caratula.lista,
        semana: p.caratula.semana,
        entrega: p.caratula.fecha_entrega || '',
        solicitante: p.caratula.solicitante || '',
        observaciones: p.caratula.observaciones || '',
        envio: '',
        recepcion: '',
        estado: 'cotizar' as Estado,
        pendiente: true,
        renglones: (p.renglones || []).map((r: any) => ({
          descripcion: r.descripcion,
          cantidad: Number(r.cantidad),
          unidad: r.unidad,
          recibido: 0,
        })),
      }));

    // Sin señal no hay a quién preguntarle: se muestra lo que está esperando.
    if (isOffline) {
      setListasObra(pendientes);
      setCargando(false);
      return;
    }

    setCargando(true);
    try {
      const { data: caratulas, error } = await supabase
        .from('requisiciones')
        .select('*')
        .eq('project_id', pid)
        .eq('is_active', true)
        .order('created_at', { ascending: false });

      // Supabase devuelve { error } en vez de lanzarlo: sin revisarlo, la
      // pantalla se queda vacía como si la obra no tuviera requisiciones.
      if (error) throw error;

      /* El trazo vive en un bucket privado: hay que firmar su dirección o la
       * imagen sale rota, en la pantalla y en el PDF. Se firman todas de un
       * jalón, no una por lista. */
      const conFirmas = await firmarCampos(caratulas || [], ['firma_url']);

      const ids = (caratulas || []).map((c: any) => c.id);
      let porLista: Record<string, Renglon[]> = {};

      if (ids.length > 0) {
        const { data: renglonesBd, error: errorRenglones } = await supabase
          .from('requisicion_renglones')
          .select('*')
          .in('requisicion_id', ids)
          .eq('is_active', true)
          .order('numero');

        if (errorRenglones) throw errorRenglones;

        for (const r of renglonesBd || []) {
          porLista[r.requisicion_id] = porLista[r.requisicion_id] || [];
          porLista[r.requisicion_id].push({
            id: r.id,
            descripcion: r.descripcion,
            cantidad: Number(r.cantidad),
            unidad: r.unidad,
            recibido: Number(r.recibido || 0),
          });
        }
      }

      /* Las cotizaciones de todas las listas de un jalón, igual que los
       * renglones: una consulta por pantalla y no una por lista. */
      const porCotizacion: Record<string, Cotizacion[]> = {};
      if (ids.length > 0) {
        const { data: cotizacionesBd, error: errorCotizaciones } = await supabase
          .from('requisicion_cotizaciones')
          .select('*')
          .in('requisicion_id', ids)
          .eq('is_active', true)
          .order('created_at');

        if (errorCotizaciones) throw errorCotizaciones;

        for (const c of cotizacionesBd || []) {
          porCotizacion[c.requisicion_id] = porCotizacion[c.requisicion_id] || [];
          porCotizacion[c.requisicion_id].push({
            id: c.id,
            proveedor: c.proveedor,
            total: Number(c.total),
            cotizados: c.renglones_cotizados,
            elegida: !!c.elegida,
            notas: c.notas || '',
          });
        }
      }

      setListasObra([
        /* Las que ya subieron también están en la base: se quedan las de la
         * bandeja sólo mientras sigan ahí, y el sincronizador las borra. */
        ...pendientes.filter((p) => !(caratulas || []).some((c: any) => c.id === p.id)),
        ...conFirmas.map((c: any) => ({
          id: c.id,
          lista: c.lista,
          semana: c.semana,
          entrega: c.fecha_entrega || '',
          solicitante: c.solicitante || '',
          observaciones: c.observaciones || '',
          envio: c.fecha_envio || '',
          recepcion: c.fecha_recepcion || '',
          estado: (c.estado in ESTADOS ? c.estado : 'cotizar') as Estado,
          renglones: porLista[c.id] || [],
          cotizaciones: porCotizacion[c.id] || [],
          /* La fecha es la bandera: si no hay fecha, no está aprobada. Es el
           * mismo criterio que usa el guardián de la base. */
          aprobacion: c.fecha_aprobacion
            ? {
                nombre: c.aprobada_nombre || 'Sin nombre',
                rol: c.aprobada_rol || '',
                fecha: c.fecha_aprobacion,
                token: c.token_firma || '',
                firmaUrl: c.firma_url || null,
              }
            : undefined,
          compra: c.gasto_id
            ? { gastoId: c.gasto_id, fecha: c.fecha_compra || '' }
            : undefined,
        })),
      ]);
    } catch (e: any) {
      Aviso.alert('No se pudo cargar', mensajeDeError(e, 'cargar las requisiciones'));
    } finally {
      setCargando(false);
    }
    // Al volver la señal se vuelve a cargar solo: así desaparece el sello de
    // "sin subir" en cuanto el sincronizador vacía la bandeja.
  }, [activeProject, isOffline]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const limpiarRenglon = () => {
    setDesc('');
    setCant('');
    setUni('pza');
    setAgregando(false);
    setEditando(null);
  };

  /* Se abre con lo que ya tenía escrito, que es lo que uno espera al tocarlo:
   * casi siempre se entra nada más a cambiar la cantidad. */
  const empezarEdicion = (i: number) => {
    const r = renglones[i];
    setDesc(r.descripcion);
    setCant(String(r.cantidad));
    setUni(r.unidad);
    setAgregando(false);
    setEditando(i);
  };

  const guardarEdicion = () => {
    const descripcion = desc.trim();
    const cantidad = Number(cant);
    if (!descripcion || !Number.isFinite(cantidad) || cantidad <= 0) {
      Aviso.alert('Falta algo', 'Escribe qué material es y cuánto se necesita.');
      return;
    }
    setRenglones((previos) =>
      previos.map((r, n) =>
        n === editando ? { ...r, descripcion, cantidad, unidad: uni.trim() || 'pza' } : r
      )
    );
    limpiarRenglon();
  };

  const agregarRenglon = () => {
    const descripcion = desc.trim();
    const cantidad = Number(cant);
    if (!descripcion || !Number.isFinite(cantidad) || cantidad <= 0) {
      Aviso.alert('Falta algo', 'Escribe qué material es y cuánto se necesita.');
      return;
    }
    setRenglones((previos) => [...previos, { descripcion, cantidad, unidad: uni.trim() || 'pza' }]);
    limpiarRenglon();
  };

  const limpiarTodo = () =>
    Aviso.alert(
      'Limpiar la lista',
      `Se quitan los ${renglones.length} renglones y la lista queda en blanco. Lo escrito no se recupera.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Limpiar',
          style: 'destructive',
          onPress: () => {
            setRenglones([]);
            limpiarRenglon();
          },
        },
      ]
    );

  /* Trae los renglones de la última lista de ese mismo tipo. No pisa lo que
   * ya se escribió: solo agrega lo que falta. */
  const copiarSemanaPasada = () => {
    const anterior = listasObra.find((l) => l.lista === listaElegida);
    if (!anterior) {
      Aviso.alert('Sin antecedente', `No hay una lista anterior de ${listaElegida} en esta obra.`);
      return;
    }
    const nuevos = anterior.renglones.filter(
      (r) => !renglones.some((y) => y.descripcion === r.descripcion)
    );
    if (nuevos.length === 0) {
      Aviso.alert('Ya están', 'Todos los renglones de esa semana ya están en la lista.');
      return;
    }
    setRenglones((previos) => [
      ...previos,
      ...nuevos.map((r) => ({ descripcion: r.descripcion, cantidad: r.cantidad, unidad: r.unidad })),
    ]);
  };

  const esOficina = profile?.role === 'admin' || profile?.role === 'oficina';
  const puedeAprobar = ROLES_QUE_APRUEBAN.includes(profile?.role || '');

  /* Oficina avisa que el material ya va en camino. Es lo que hoy se dice por
   * WhatsApp y nadie vuelve a encontrar: aquí queda en la lista, y el
   * residente lo ve sin preguntar. */
  const marcarEnCamino = (l: Lista) => {
    /* Sin firma no sale material. El aviso se da aquí para explicar por qué,
     * pero quien de verdad lo impide es el guardián de la base: si esto
     * fallara, el update de abajo truena igual. */
    if (!l.aprobacion) {
      Aviso.alert(
        'Falta la aprobación',
        'Esta requisición no está autorizada. Primero tiene que firmarla quien aprueba.'
      );
      return;
    }

    Aviso.alert(
      'Marcar como enviada',
      `Se avisa que el material de ${l.lista} ya va en camino a la obra.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Ya se mandó',
          onPress: async () => {
            const { error } = await supabase
              .from('requisiciones')
              .update({ estado: 'camino', fecha_envio: new Date().toISOString() })
              .eq('id', l.id);

            if (error) {
              Aviso.alert('No se pudo', mensajeDeError(error, 'marcar la requisición'));
              return;
            }
            setAbierta(null);
            await cargar();
          },
        },
      ]
    );
  };

  /* Se abre con lo que falta ya escrito: casi siempre llega todo lo que se
   * debe, y así es un toque en vez de teclear renglón por renglón. */
  const abrirRecibir = (l: Lista) => {
    const inicial: Record<number, string> = {};
    l.renglones.forEach((r, i) => {
      const falta = r.cantidad - (r.recibido ?? 0);
      inicial[i] = falta > 0 ? String(falta) : '0';
    });
    setLlegaron(inicial);
    setAbierta(null);
    setRecibiendo(l);
  };

  const guardarRecibido = async () => {
    if (!recibiendo) return;

    setGuardando(true);
    try {
      /* Lo que llegó se suma a lo que ya había: una entrega parcial no borra
       * la anterior. Y no se deja pasar de lo pedido, que sería un error de
       * dedo imposible de distinguir después. */
      const actualizados = recibiendo.renglones.map((r, i) => {
        const suma = Number(llegaron[i] || 0);
        const valido = Number.isFinite(suma) && suma > 0 ? suma : 0;
        const total = Math.min(r.cantidad, (r.recibido ?? 0) + valido);
        return { ...r, recibido: total };
      });

      for (const r of actualizados) {
        if (!r.id) continue;
        const { error } = await supabase
          .from('requisicion_renglones')
          .update({ recibido: r.recibido })
          .eq('id', r.id);
        if (error) throw error;
      }

      const completa = actualizados.every((r) => (r.recibido ?? 0) >= r.cantidad);
      const { error: errorEstado } = await supabase
        .from('requisiciones')
        /* La fecha se mueve con cada entrega: en una lista que llegó en dos
         * vueltas, la que importa es la de la vuelta que la completó. */
        .update({
          estado: completa ? 'cerrada' : 'medias',
          fecha_recepcion: new Date().toISOString(),
        })
        .eq('id', recibiendo.id);
      if (errorEstado) throw errorEstado;

      setRecibiendo(null);
      setLlegaron({});
      await cargar();

      if (completa) {
        Aviso.alert('Lista completa', 'Llegó todo lo que se pidió. La requisición queda cerrada.');
      }
    } catch (e: any) {
      Aviso.alert('No se pudo guardar', mensajeDeError(e, 'registrar lo que llegó'));
    } finally {
      setGuardando(false);
    }
  };

  /* ---------- Cotizaciones ---------- */

  const abrirCotizar = (l: Lista) => {
    setProveedor('');
    setTotalCotiza('');
    setCotizados(String(l.renglones.length));
    setNotasCotiza('');
    setAbierta(null);
    setCotizando(l);
  };

  const guardarCotizacion = async () => {
    if (!cotizando) return;

    const nombre = proveedor.trim();
    const monto = Number(totalCotiza.replace(/[^0-9.]/g, ''));
    if (!nombre) {
      Aviso.alert('Falta el proveedor', 'Escribe de quién es la cotización.');
      return;
    }
    if (!Number.isFinite(monto) || monto <= 0) {
      Aviso.alert('Falta el total', 'Escribe cuánto cotizó, en pesos.');
      return;
    }

    setGuardando(true);
    try {
      const cuantos = Number(cotizados);
      const { error } = await supabase.from('requisicion_cotizaciones').insert([
        {
          requisicion_id: cotizando.id,
          proveedor: nombre,
          total: monto,
          renglones_cotizados:
            Number.isFinite(cuantos) && cuantos > 0 ? Math.round(cuantos) : null,
          notas: notasCotiza.trim() || null,
          created_by: profile?.id ?? null,
        },
      ]);
      if (error) throw error;

      /* La primera cotización mueve la lista sola: tener precio ES estar
       * cotizada, y pedirle a alguien que además lo marque es pedirle que
       * repita lo que acaba de decir. */
      if (cotizando.estado === 'cotizar') {
        const { error: errorEstado } = await supabase
          .from('requisiciones')
          .update({ estado: 'cotizada' })
          .eq('id', cotizando.id);
        if (errorEstado) throw errorEstado;
      }

      setCotizando(null);
      await cargar();
    } catch (e: any) {
      Aviso.alert('No se pudo guardar', mensajeDeError(e, 'guardar la cotización'));
    } finally {
      setGuardando(false);
    }
  };

  /* Elegir es un cambio de opinión frecuente, así que no pregunta nada: se
   * toca otra y listo. La base cuida que solo quede una viva. */
  const elegirCotizacion = async (l: Lista, c: Cotizacion) => {
    try {
      const { error: errorQuitar } = await supabase
        .from('requisicion_cotizaciones')
        .update({ elegida: false })
        .eq('requisicion_id', l.id)
        .eq('elegida', true);
      if (errorQuitar) throw errorQuitar;

      if (!c.elegida) {
        const { error } = await supabase
          .from('requisicion_cotizaciones')
          .update({ elegida: true })
          .eq('id', c.id);
        if (error) throw error;
      }

      await cargar();
      setAbierta((previa) =>
        previa && previa.id === l.id
          ? {
              ...previa,
              cotizaciones: (previa.cotizaciones || []).map((x) => ({
                ...x,
                elegida: !c.elegida && x.id === c.id,
              })),
            }
          : previa
      );
    } catch (e: any) {
      Aviso.alert('No se pudo', mensajeDeError(e, 'elegir la cotización'));
    }
  };

  const borrarCotizacion = (l: Lista, c: Cotizacion) =>
    Aviso.alert('Quitar la cotización', `Se quita la de ${c.proveedor}. ¿Seguro?`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Quitar',
        style: 'destructive',
        onPress: async () => {
          const { error } = await supabase
            .from('requisicion_cotizaciones')
            .update({ is_active: false })
            .eq('id', c.id);
          if (error) {
            Aviso.alert('No se pudo', mensajeDeError(error, 'quitar la cotización'));
            return;
          }
          setAbierta(null);
          await cargar();
        },
      },
    ]);

  const abrirAprobar = (l: Lista) => {
    setAbierta(null);
    setAprobando(l);
  };

  /* Guarda la aprobación firmada.
   *
   * La llama el recuadro de firma por onOK, con el trazo ya recortado. El
   * orden importa: primero sube el trazo y sólo si eso salió bien escribe la
   * aprobación. Al revés quedaría una requisición autorizada con la firma
   * rota, que es peor que una sin autorizar.
   */
  const guardarAprobacion = async (trazo: string) => {
    if (!aprobando) return;

    if (!trazo || trazo.length < 100) {
      Aviso.alert('Falta la firma', 'Firma en el recuadro antes de autorizar.');
      return;
    }

    setGuardando(true);
    try {
      const firmaUrl = await subirArchivo(trazo, 'identificaciones', {
        carpeta: 'firmas',
        prefijo: `aprobacion_${aprobando.id}`,
        extension: 'png',
        contentType: 'image/png',
      });

      /* El folio lleva la hora y un pedazo al azar: dos aprobaciones del mismo
       * segundo tendrían el mismo folio y dejarían de servir para distinguir
       * una de otra. Es el mismo formato que el de la responsiva. */
      const token = `RQ-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

      /* El estado solo avanza desde antes de la compra. Una lista vieja que
       * ya iba en camino o llegó a medias existe en la base sin aprobación;
       * firmarla ahora no puede regresarla a "Aprobada" y borrar que el
       * material ya se movió. */
      const avanza = aprobando.estado === 'cotizar' || aprobando.estado === 'cotizada';

      const { error } = await supabase
        .from('requisiciones')
        .update({
          ...(avanza ? { estado: 'aprobada' as Estado } : {}),
          /* El nombre y el rol se congelan aquí: de la base salen tal cual se
           * guardaron, aunque esa persona cambie de puesto después. El id de
           * quien firma no se manda, lo pone el guardián con la sesión: si lo
           * mandara la pantalla, bastaría con cambiarlo para firmar en nombre
           * de otro. */
          aprobada_nombre: profile?.name || profile?.full_name || 'Sin nombre',
          aprobada_rol: profile?.displayRole || '',
          firma_url: firmaUrl,
          token_firma: token,
          fecha_aprobacion: new Date().toISOString(),
        })
        .eq('id', aprobando.id);

      // Supabase no lanza el error, lo devuelve: sin esto la pantalla diría
      // que quedó autorizada y en la base no habría nada.
      if (error) throw error;

      setAprobando(null);
      await cargar();
      Aviso.alert('Autorizada', `${aprobando.lista} queda aprobada. Ya se puede mandar.`);
    } catch (e: any) {
      Aviso.alert('No se pudo autorizar', mensajeDeError(e, 'guardar la aprobación'));
    } finally {
      setGuardando(false);
    }
  };

  /* Registra la compra: aquí es donde la requisición se vuelve dinero.
   *
   * El gasto se escribe en Gastos Generales, que es donde vive el dinero de
   * la obra, y aquí sólo queda el hilo que lo señala. El peso se escribe una
   * sola vez: si esto lo guardara también en la requisición, el mismo gasto
   * aparecería en dos módulos y el estado de cuenta lo contaría doble.
   *
   * No se compra sin firma, y no lo cuida esta pantalla: lo cuida el guardián
   * de sql/requisicion_compra.sql.
   */
  const registrarCompra = (l: Lista) => {
    if (!l.aprobacion) {
      Aviso.alert(
        'Falta la aprobación',
        'No se puede comprar sin la firma de quien autoriza. Primero hay que aprobarla.'
      );
      return;
    }

    /* El importe sale de la cotización elegida y de ningún otro lado. Sin una
     * elegida no hay cifra que registrar, y una cifra tecleada aparte sería
     * un monto que no coincide con ninguna cotización. */
    const elegida = l.cotizaciones?.find((c) => c.elegida);
    if (!elegida) {
      Aviso.alert(
        'Falta elegir la cotización',
        'El importe de la compra sale de la cotización elegida. Toca una para elegirla.'
      );
      return;
    }

    Aviso.alert(
      'Registrar la compra',
      `Se registra un gasto de ${comoPesos(elegida.total)} a ${elegida.proveedor} en Gastos Generales, como material y ya pagado. Si no se pagó de contado, el gasto se corrige ahí.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Registrar',
          onPress: async () => {
            setGuardando(true);
            let gastoId: string | null = null;
            try {
              /* El gasto primero: si esto falla no se tocó nada y la
               * requisición sigue como estaba. */
              const { data: gasto, error: errorGasto } = await supabase
                .from('gastos_generales')
                .insert([
                  {
                    project_id: activeProject?.id,
                    concepto: `Requisición ${l.lista} · semana del ${l.semana}`,
                    monto: elegida.total,
                    categoria: 'material',
                    estado_pago: 'pagado',
                    monto_pagado: elegida.total,
                    /* Un renglón por el total: el desglose ya está en la
                     * requisición, y repetirlo aquí sería escribirlo dos
                     * veces en dos lugares que se pueden contradecir. */
                    cantidad: 1,
                    precio_unitario: elegida.total,
                    proveedor: elegida.proveedor,
                    is_active: true,
                    fecha: new Date().toISOString(),
                  },
                ])
                .select('id')
                .single();

              if (errorGasto) throw errorGasto;
              gastoId = gasto?.id ?? null;
              if (!gastoId) throw new Error('El gasto se guardó sin devolver su id.');

              const { error: errorLista } = await supabase
                .from('requisiciones')
                .update({
                  /* Igual que al aprobar: el sello sólo avanza desde antes de
                   * la compra. Una lista que ya iba en camino no regresa a
                   * "Comprada" por registrarle el gasto tarde. */
                  ...(l.estado === 'cotizar' ||
                  l.estado === 'cotizada' ||
                  l.estado === 'aprobada'
                    ? { estado: 'comprada' as Estado }
                    : {}),
                  gasto_id: gastoId,
                  fecha_compra: new Date().toISOString(),
                })
                .eq('id', l.id);

              if (errorLista) throw errorLista;

              gastoId = null; // ya quedó enlazado: no hay que deshacerlo
              setAbierta(null);
              await cargar();
              Aviso.alert(
                'Compra registrada',
                `${comoPesos(elegida.total)} quedaron como gasto de material de la obra.`
              );
            } catch (e: any) {
              /* Si el gasto entró pero la requisición no lo pudo enlazar,
               * queda un peso contado sin dueño. Se retira. Es el caso que
               * más caro sale: nadie lo vería hasta cuadrar el mes. */
              if (gastoId) {
                await supabase
                  .from('gastos_generales')
                  .update({ is_active: false })
                  .eq('id', gastoId);
              }
              Aviso.alert('No se pudo registrar', mensajeDeError(e, 'registrar la compra'));
            } finally {
              setGuardando(false);
            }
          },
        },
      ]
    );
  };

  /* Solo se deja editar antes de cotizar. Después ya hay precios y puede
   * haber material en camino colgando de esos renglones: cambiarlos ahí
   * dejaría la cotización hablando de otra lista. */
  const sePuedeEditar = (l: Lista) => l.pendiente || l.estado === 'cotizar';

  const abrirParaEditar = (l: Lista) => {
    setAbierta(null);
    setEditandoLista(l);
    setListaElegida(l.lista);
    setEntrega(l.entrega ? new Date(l.entrega + 'T12:00:00') : null);
    setObservaciones(l.observaciones);
    setRenglones(l.renglones.map((r) => ({ ...r })));
    limpiarRenglon();
    setNueva(true);
  };

  const cerrarFormulario = () => {
    setNueva(false);
    setEditandoLista(null);
    setRenglones([]);
    setEntrega(null);
    setObservaciones('');
    limpiarRenglon();
  };

  /* Se guarda la carátula y luego sus renglones.
   *
   * Si los renglones fallan después de que la carátula entró, se borra la
   * carátula: una requisición sin renglones no se puede leer ni corregir, y
   * dejarla ahí es peor que no haberla guardado.
   */
  const guardar = async () => {
    const pid = activeProject?.id;
    if (!pid) {
      Aviso.alert('Sin obra', 'Entra a tu obra antes de levantar una requisición.');
      return;
    }
    if (renglones.length === 0) {
      Aviso.alert('Lista vacía', 'Agrega al menos un renglón antes de guardarla.');
      return;
    }
    /* Sin señal se guarda en el teléfono y se sube solo al volver el internet.
     * El id lo pone el teléfono para que los renglones sepan de quién son
     * antes de que exista la fila en la base, y para que un reintento escriba
     * encima en vez de duplicar la lista. */
    if (isOffline) {
      // Editar una que ya subió necesita la base; una que sigue en la bandeja
      // se puede corregir aquí mismo, que es la que acaba de escribir.
      if (editandoLista && !editandoLista.pendiente) {
        Aviso.alert(
          'Sin conexión',
          'Esta requisición ya está en el servidor y no se puede corregir sin señal. Levántala de nuevo o espera a tener internet.'
        );
        return;
      }

      setGuardando(true);
      try {
        const id = editandoLista?.id || Crypto.randomUUID();
        const registro = {
          caratula: {
            id,
            project_id: pid,
            lista: listaElegida,
            semana: rangoSemana(inicioDeSemana()),
            fecha_entrega: entrega ? entrega.toISOString().slice(0, 10) : null,
            solicitante: profile?.full_name || profile?.name || null,
            observaciones: observaciones.trim() || null,
            estado: 'cotizar',
            created_by: profile?.id || null,
            is_active: true,
          },
          renglones: renglones.map((r, i) => ({
            requisicion_id: id,
            numero: i + 1,
            descripcion: r.descripcion,
            cantidad: r.cantidad,
            unidad: r.unidad,
            recibido: 0,
            is_active: true,
          })),
        };

        if (editandoLista) {
          const bandeja = await leerBandeja(BANDEJAS.requisiciones);
          await reemplazarBandeja(
            BANDEJAS.requisiciones,
            bandeja.map((p: any) => (p?.caratula?.id === id ? registro : p))
          );
        } else {
          await guardarEnBandeja(BANDEJAS.requisiciones, registro);
        }

        cerrarFormulario();
        await cargar();
        Aviso.alert(
          'Guardada en el teléfono',
          'Se sube sola en cuanto haya señal. Mientras tanto aparece marcada como sin subir.'
        );
      } catch (e: any) {
        Aviso.alert('No se pudo guardar', mensajeDeError(e, 'guardar la requisición en el teléfono'));
      } finally {
        setGuardando(false);
      }
      return;
    }

    setGuardando(true);
    try {
      /* Al editar se cambia la carátula y se rehacen los renglones. Son
       * pocos y se editan antes de cotizar, así que rehacerlos sale más
       * barato y más claro que ir comparando cuál cambió. */
      if (editandoLista) {
        const { error: errorCaratula } = await supabase
          .from('requisiciones')
          .update({
            lista: listaElegida,
            fecha_entrega: entrega ? entrega.toISOString().slice(0, 10) : null,
            observaciones: observaciones.trim() || null,
          })
          .eq('id', editandoLista.id);

        if (errorCaratula) throw errorCaratula;

        const { error: errorBorrado } = await supabase
          .from('requisicion_renglones')
          .delete()
          .eq('requisicion_id', editandoLista.id);

        if (errorBorrado) throw errorBorrado;

        const nuevos = renglones.map((r, i) => ({
          requisicion_id: editandoLista.id,
          numero: i + 1,
          descripcion: r.descripcion,
          cantidad: r.cantidad,
          unidad: r.unidad,
          recibido: r.recibido || 0,
          is_active: true,
        }));

        const { error: errorNuevos } = await supabase
          .from('requisicion_renglones')
          .insert(nuevos);

        /* Si los nuevos no entran, los viejos ya se borraron: se reponen con
         * lo que la pantalla todavía tiene en memoria, para no dejar la
         * requisición sin renglones. */
        if (errorNuevos) {
          await supabase.from('requisicion_renglones').insert(
            editandoLista.renglones.map((r, i) => ({
              requisicion_id: editandoLista.id,
              numero: i + 1,
              descripcion: r.descripcion,
              cantidad: r.cantidad,
              unidad: r.unidad,
              recibido: r.recibido || 0,
              is_active: true,
            }))
          );
          throw errorNuevos;
        }

        cerrarFormulario();
        await cargar();
        return;
      }

      const { data: creada, error } = await supabase
        .from('requisiciones')
        .insert([
          {
            project_id: pid,
            lista: listaElegida,
            semana: rangoSemana(inicioDeSemana()),
            fecha_entrega: entrega ? entrega.toISOString().slice(0, 10) : null,
            /* El nombre se congela: si mañana esta persona lo corrige en su
             * perfil, la requisición de hoy debe seguir diciendo lo de hoy. */
            solicitante: profile?.full_name || profile?.name || null,
            observaciones: observaciones.trim() || null,
            estado: 'cotizar',
            created_by: profile?.id || null,
            is_active: true,
          },
        ])
        .select()
        .single();

      if (error) throw error;

      const { error: errorRenglones } = await supabase.from('requisicion_renglones').insert(
        renglones.map((r, i) => ({
          requisicion_id: creada.id,
          numero: i + 1,
          descripcion: r.descripcion,
          cantidad: r.cantidad,
          unidad: r.unidad,
          recibido: 0,
          is_active: true,
        }))
      );

      if (errorRenglones) {
        await supabase.from('requisiciones').delete().eq('id', creada.id);
        throw errorRenglones;
      }

      cerrarFormulario();
      await cargar();
    } catch (e: any) {
      Aviso.alert('No se pudo guardar', mensajeDeError(e, 'guardar la requisición'));
    } finally {
      setGuardando(false);
    }
  };

  /* El papel sale en hoja de ROCAL o de JD, igual que los otros siete
   * documentos: se usa el mismo cuadro con los dos logos, no uno nuevo. */
  const generarPdf = async (l: Lista) => {
    if (l.renglones.length === 0) {
      Aviso.alert('Lista vacía', 'Esta requisición no tiene renglones que imprimir.');
      return;
    }

    const empresa = await pedirEmpresa();
    if (!empresa) return;

    try {
      const encabezado = [
        `Lista: ${l.lista}`,
        `Semana del ${l.semana}`,
        l.entrega ? `Entregar en obra el ${comoTexto(l.entrega)}` : '',
        l.solicitante ? `Solicitante: ${l.solicitante}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      await exportarReporte(
        {
          titulo: 'CONSTRUCTORA ROCAL',
          subtitulo: `Requisición semanal de materiales\n${activeProject?.name || 'Obra'}\n${encabezado}`,
          columnas: ['No.', 'Descripción', 'Cantidad', 'Unidad'],
          // La cantidad a la derecha; la descripción es larga y va a la izquierda.
          columnasNumericas: [2],
          filas: l.renglones.map((r, i) => [i + 1, r.descripcion, r.cantidad, r.unidad]),
          empresa,
          /* Sin aprobación el papel sale sin pie firmado, y eso está bien:
           * una requisición por autorizar es justo la que se imprime para
           * llevarla a firmar. */
          firma: l.aprobacion
            ? {
                url: l.aprobacion.firmaUrl,
                nombre: l.aprobacion.nombre,
                rol: l.aprobacion.rol,
                fecha: comoFechaFirma(l.aprobacion.fecha),
                token: l.aprobacion.token,
                concepto: 'Autorizó',
              }
            : null,
        },
        `Requisicion_${l.lista.replace(/[^\w]+/g, '_')}.pdf`
      );
    } catch (e: any) {
      Aviso.alert('No se pudo generar', mensajeDeError(e, 'generar la requisición'));
    }
  };

  /* Las categorías salen de lo que ya hay en la obra, no de una lista fija:
   * si aquí nunca se ha pedido acero, no tiene caso ofrecer ese botón. */
  const categorias = useMemo(() => {
    const vistas = new Set(listasObra.map((l) => l.lista));
    return Array.from(vistas).sort((a, b) => a.localeCompare(b, 'es'));
  }, [listasObra]);

  const visibles = listasObra.filter((l) => {
    if (
      filtro === 'por_enviar' &&
      !['cotizar', 'cotizada', 'aprobada', 'comprada'].includes(l.estado)
    )
      return false;
    if (filtro === 'enviadas' && !['camino', 'medias'].includes(l.estado)) return false;
    if (filtro === 'cerrada' && l.estado !== 'cerrada') return false;

    if (categoria !== 'todas' && l.lista !== categoria) return false;

    /* El buscador entra a los renglones, que es donde está lo que uno
     * recuerda: nadie busca "Ferretería", busca "varilla" o "cemento". */
    const texto = plano(busqueda).trim();
    if (!texto) return true;
    return [l.lista, l.semana, l.solicitante, l.observaciones, ...l.renglones.map((r) => r.descripcion)]
      .some((campo) => plano(campo || '').includes(texto));
  });

  const faltantes = (l: Lista) =>
    l.renglones.filter((r) => (r.recibido ?? 0) < r.cantidad).length;

  /* El mismo formulario sirve para agregar y para editar: lo único que cambia
   * es el botón y a dónde va lo escrito. */
  const formularioRenglon = (textoBoton: string, alGuardar: () => void) => (
    <View style={estilos.cajaRenglon}>
    <TextInput
      style={estilos.campo}
      placeholder="Qué material, con medidas"
      placeholderTextColor="#94A3B8"
      value={desc}
      onChangeText={setDesc}
      autoFocus
      multiline
    />

    {/* Lo ya pedido en la obra. Al elegir uno se llena también la
        unidad, que es donde más se equivoca uno con prisa. */}
    {sugerencias.map((s) => (
      <TouchableOpacity
        key={s.descripcion}
        style={estilos.sugerencia}
        onPress={() => {
          setDesc(s.descripcion);
          setUni(s.unidad);
        }}
      >
        <Feather name="corner-down-left" size={13} color="#2563EB" />
        <Text style={estilos.sugerenciaTexto} numberOfLines={2}>
          {s.descripcion}
        </Text>
        <Text style={estilos.sugerenciaUnidad}>{s.unidad}</Text>
      </TouchableOpacity>
    ))}

    <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
      <TextInput
        style={[estilos.campo, { flex: 1 }]}
        placeholder="Cantidad"
        placeholderTextColor="#94A3B8"
        keyboardType="numeric"
        value={cant}
        onChangeText={setCant}
      />
      <TextInput
        style={[estilos.campo, { width: 90 }]}
        placeholder="pza"
        placeholderTextColor="#94A3B8"
        value={uni}
        onChangeText={setUni}
      />
    </View>

    <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
      <TouchableOpacity style={[estilos.accionChica, { flex: 1 }]} onPress={alGuardar}>
        <Text style={estilos.accionChicaTexto}>{textoBoton}</Text>
      </TouchableOpacity>
      <TouchableOpacity style={estilos.cancelarChico} onPress={limpiarRenglon}>
        <Text style={estilos.cancelarChicoTexto}>Cancelar</Text>
      </TouchableOpacity>
    </View>
  </View>
  );

  return (
    <View style={estilos.contenedor}>
      <View style={estilos.encabezado}>
        <View style={estilos.filaSuperior}>
          <TouchableOpacity onPress={() => regresar()} style={{ padding: 4, marginLeft: -4 }}>
            <Feather name="chevron-left" size={28} color="#FFF" />
          </TouchableOpacity>
          <Text style={estilos.rotulo}>REQUISICIONES</Text>
          <View style={{ width: 28 }} />
        </View>
        <View style={{ alignItems: 'center', marginTop: 5 }}>
          <Text style={estilos.titulo}>Requisición de materiales</Text>
          {activeProject?.name ? <Text style={estilos.obra}>📍 {activeProject.name}</Text> : null}
        </View>
      </View>

      {/* Aquí vivía el aviso de que la compra no se guardaba en ningún lado.
          Ya se guarda, así que el aviso se fue: un letrero que dice algo que
          dejó de ser cierto enseña a no leer los letreros. */}

      {/* Dicho con todas sus letras: sin el rótulo, una fila de botones
          redondos arriba de una lista parece una barra de pestañas. */}
      <View style={estilos.rotuloFiltros}>
        <Feather name="filter" size={13} color="#64748B" />
        <Text style={estilos.rotuloFiltrosTexto}>FILTRAR</Text>
        {filtro !== 'todas' || categoria !== 'todas' || busqueda ? (
          <TouchableOpacity
            onPress={() => {
              setFiltro('todas');
              setCategoria('todas');
              setBusqueda('');
            }}
            hitSlop={8}
          >
            <Text style={estilos.limpiarFiltros}>Quitar filtros</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <View style={estilos.filtros}>
        <Desplegable
          rotulo="ESTADO"
          valor={filtro}
          opciones={FILTROS.map((f) => ({ clave: f.clave, etiqueta: f.etiqueta }))}
          alCambiar={setFiltro}
        />

        {/* El de listas sólo cuando hay de dónde escoger: con una sola lista
            sería un desplegable de una opción. */}
        {categorias.length > 1 ? (
          <Desplegable
            rotulo="LISTA"
            valor={categoria}
            opciones={[
              { clave: 'todas', etiqueta: 'Todas' },
              ...categorias.map((c) => ({ clave: c, etiqueta: c })),
            ]}
            alCambiar={setCategoria}
          />
        ) : null}
      </View>

      <View style={estilos.buscador}>
        <Feather name="search" size={16} color="#64748B" />
        <TextInput
          style={estilos.buscadorEntrada}
          placeholder="Buscar material, semana o quien la pidió..."
          value={busqueda}
          onChangeText={setBusqueda}
          placeholderTextColor="#94A3B8"
        />
        {busqueda.length > 0 ? (
          <TouchableOpacity onPress={() => setBusqueda('')} hitSlop={8}>
            <Feather name="x" size={16} color="#94A3B8" />
          </TouchableOpacity>
        ) : null}
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 6, paddingBottom: 40 }}>
        {visibles.map((l) => {
          const estado = ESTADOS[l.estado];
          const pendientes = faltantes(l);
          return (
            <TouchableOpacity key={l.id} style={estilos.tarjeta} onPress={() => setAbierta(l)} activeOpacity={0.7}>
              <View style={estilos.tarjetaFila}>
                <Text style={estilos.tarjetaTitulo}>{l.lista}</Text>
                {/* Mientras no suba, lo que importa no es en qué estado va
                    sino que todavía no la ve nadie más. */}
                <View
                  style={[
                    estilos.sello,
                    { backgroundColor: l.pendiente ? '#E2E8F0' : estado.fondo },
                  ]}
                >
                  <Text
                    style={[estilos.selloTexto, { color: l.pendiente ? '#475569' : estado.color }]}
                  >
                    {l.pendiente ? 'Sin subir' : estado.etiqueta}
                  </Text>
                </View>
              </View>

              <Text style={estilos.tarjetaSemana}>Semana del {l.semana}</Text>

              <View style={estilos.tarjetaPie}>
                <View style={estilos.dato}>
                  <Feather name="list" size={12} color="#64748B" />
                  <Text style={estilos.datoTexto}>{l.renglones.length} renglones</Text>
                </View>

                {/* Si ya se eligió, en la tarjeta vale más el monto que el
                  * conteo: es lo que se pregunta de un vistazo. */}
                {l.cotizaciones?.length ? (
                  <View style={estilos.dato}>
                    <Feather name="tag" size={12} color="#64748B" />
                    <Text style={estilos.datoTexto}>
                      {(() => {
                        const elegida = l.cotizaciones.find((c) => c.elegida);
                        if (elegida) return comoPesos(elegida.total);
                        return `${l.cotizaciones.length} cotización${
                          l.cotizaciones.length > 1 ? 'es' : ''
                        }`;
                      })()}
                    </Text>
                  </View>
                ) : null}

                {/* En la tarjeta cabe una sola: si ya llegó, la de llegada es
                  * la que contesta; si no, la de cuándo salió. */}
                {l.recepcion || l.envio ? (
                  <View style={estilos.dato}>
                    <Feather
                      name={l.recepcion ? 'check-circle' : 'truck'}
                      size={12}
                      color="#64748B"
                    />
                    <Text style={estilos.datoTexto}>
                      {l.recepcion
                        ? `llegó ${comoFechaHora(l.recepcion)}`
                        : `se mandó ${comoFechaHora(l.envio)}`}
                    </Text>
                  </View>
                ) : null}

                {l.estado === 'medias' ? (
                  <View style={estilos.dato}>
                    <Feather name="alert-circle" size={12} color="#B45309" />
                    <Text style={[estilos.datoTexto, { color: '#B45309' }]}>
                      faltan {pendientes}
                    </Text>
                  </View>
                ) : null}
              </View>
            </TouchableOpacity>
          );
        })}

        {cargando ? (
          <SkeletonLista filas={3} />
        ) : visibles.length === 0 ? (
          <Text style={estilos.vacio}>
            {listasObra.length === 0
              ? `Todavía no hay requisiciones en ${activeProject?.name || 'esta obra'}. Levanta la primera con el botón de abajo.`
              : busqueda.trim()
                ? `Nada que diga "${busqueda.trim()}" en esta obra.`
                : 'No hay listas con ese filtro.'}
          </Text>
        ) : null}

        <TouchableOpacity
          style={estilos.botonNueva}
          onPress={() => {
            setEditandoLista(null);
            setNueva(true);
          }}
        >
          <Feather name="plus-circle" size={18} color="#FFF" />
          <Text style={estilos.botonNuevaTexto}>Nueva lista semanal</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* ---------- El detalle de una lista ---------- */}
      <Modal visible={!!abierta} animationType="slide" transparent onRequestClose={() => setAbierta(null)}>
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAbierta(null)} />
          <View style={estilos.hoja}>
            <ScrollView showsVerticalScrollIndicator={false}>
              {abierta ? (
                <>
                  <Text style={estilos.hojaTitulo}>{abierta.lista}</Text>
                  <Text style={estilos.hojaSub}>Semana del {abierta.semana}</Text>

                  {abierta.pendiente ? (
                    <View style={estilos.letreroPendiente}>
                      <Feather name="clock" size={14} color="#475569" />
                      <Text style={estilos.letreroPendienteTexto}>
                        Guardada en este teléfono. Se sube sola al haber señal; hasta entonces
                        oficina no la ve y no se puede marcar como enviada.
                      </Text>
                    </View>
                  ) : null}

                  <View style={estilos.datosCaja}>
                    <Text style={estilos.datoLinea}>
                      <Text style={estilos.datoEtiqueta}>Entregar en obra: </Text>
                      {abierta.entrega ? comoTexto(abierta.entrega) : 'Sin fecha'}
                    </Text>
                    <Text style={estilos.datoLinea}>
                      <Text style={estilos.datoEtiqueta}>Solicitante: </Text>
                      {abierta.solicitante}
                    </Text>
                    {/* Solo cuando ya pasaron: una línea que dice "Sin fecha"
                      * en una lista recién levantada no informa nada. */}
                    {abierta.envio ? (
                      <Text style={estilos.datoLinea}>
                        <Text style={estilos.datoEtiqueta}>Se mandó: </Text>
                        {comoFechaHora(abierta.envio)}
                      </Text>
                    ) : null}
                    {abierta.recepcion ? (
                      <Text style={estilos.datoLinea}>
                        <Text style={estilos.datoEtiqueta}>Llegó a obra: </Text>
                        {comoFechaHora(abierta.recepcion)}
                      </Text>
                    ) : null}
                  </View>

                  <Text style={estilos.seccion}>Renglones</Text>
                  {abierta.renglones.map((r, i) => {
                    const falta = (r.recibido ?? 0) < r.cantidad;
                    return (
                      <View key={i} style={estilos.renglon}>
                        <Text style={estilos.renglonNo}>{i + 1}</Text>
                        <View style={{ flex: 1 }}>
                          <Text style={estilos.renglonTexto}>{r.descripcion}</Text>
                          {/* Solo cuando ya empezó a llegar. En una lista
                              recién levantada, "llegaron 0 de 1" en ámbar
                              parece un problema y no lo es: nadie ha ido
                              por el material todavía. */}
                          {(r.recibido ?? 0) > 0 ? (
                            <Text style={[estilos.renglonRecibido, falta && { color: '#B45309' }]}>
                              {falta
                                ? `Llegaron ${r.recibido} de ${r.cantidad} · faltan ${r.cantidad - (r.recibido ?? 0)}`
                                : 'Completo'}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={estilos.renglonCantidad}>
                          {r.cantidad} {r.unidad}
                        </Text>
                      </View>
                    );
                  })}

                  {abierta.cotizaciones?.length ? (
                    <>
                      <Text style={estilos.seccion}>Cotizaciones</Text>
                      {abierta.cotizaciones.map((c) => {
                        /* Incompleta: cotizó menos renglones de los que tiene
                         * la lista. Es la razón más común de que una salga
                         * "más barata", y hay que verla antes de elegir. */
                        const incompleta =
                          typeof c.cotizados === 'number' &&
                          c.cotizados > 0 &&
                          c.cotizados < abierta.renglones.length;
                        return (
                          <TouchableOpacity
                            key={c.id}
                            style={[estilos.cotiza, c.elegida && estilos.cotizaMejor]}
                            onPress={() => esOficina && elegirCotizacion(abierta, c)}
                            onLongPress={() => esOficina && borrarCotizacion(abierta, c)}
                            disabled={!esOficina}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={estilos.cotizaProveedor}>{c.proveedor}</Text>
                              <Text
                                style={[estilos.cotizaRenglones, incompleta && estilos.cotizaFalta]}
                              >
                                {typeof c.cotizados === 'number' && c.cotizados > 0
                                  ? `${c.cotizados} de ${abierta.renglones.length} renglones`
                                  : `${abierta.renglones.length} renglones`}
                              </Text>
                              {c.notas ? (
                                <Text style={estilos.cotizaNotas}>{c.notas}</Text>
                              ) : null}
                            </View>
                            <View style={{ alignItems: 'flex-end' }}>
                              <Text style={estilos.cotizaTotal}>{comoPesos(c.total)}</Text>
                              {c.elegida ? (
                                <Text style={estilos.cotizaSello}>ELEGIDA</Text>
                              ) : null}
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                      {esOficina ? (
                        <Text style={estilos.pista}>
                          Toca una para elegirla. Déjala apretada para quitarla.
                        </Text>
                      ) : null}
                    </>
                  ) : null}

                  {/* La aprobación firmada, cuando ya existe. Se enseña a
                      todos, no solo a quien puede firmar: lo que el residente
                      necesita saber es si ya está autorizada y quién lo hizo. */}
                  {abierta.aprobacion ? (
                    <View style={estilos.aprobacion}>
                      <View style={estilos.aprobacionFila}>
                        <Feather name="check-circle" size={15} color="#047857" />
                        <Text style={estilos.aprobacionTitulo}>Autorizada</Text>
                      </View>
                      {abierta.aprobacion.firmaUrl ? (
                        <Image
                          source={{ uri: abierta.aprobacion.firmaUrl }}
                          style={estilos.aprobacionTrazo}
                          resizeMode="contain"
                        />
                      ) : null}
                      <Text style={estilos.aprobacionNombre}>{abierta.aprobacion.nombre}</Text>
                      {abierta.aprobacion.rol ? (
                        <Text style={estilos.aprobacionDato}>{abierta.aprobacion.rol}</Text>
                      ) : null}
                      <Text style={estilos.aprobacionDato}>
                        {comoFechaFirma(abierta.aprobacion.fecha)}
                      </Text>
                      {abierta.aprobacion.token ? (
                        <Text style={estilos.aprobacionFolio}>
                          FOLIO: {abierta.aprobacion.token}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}

                  {/* Aprobar es de quien está arriba del residente, y necesita
                      señal: se firma en escritorio, no en la obra. Una lista
                      sin subir todavía no existe en la base, así que tampoco
                      se puede autorizar. */}
                  {puedeAprobar &&
                  !abierta.aprobacion &&
                  !abierta.pendiente &&
                  !isOffline &&
                  abierta.estado !== 'cerrada' ? (
                    <TouchableOpacity
                      style={estilos.accion}
                      onPress={() => abrirAprobar(abierta)}
                    >
                      <Feather name="edit-3" size={15} color="#FFF" />
                      <Text style={estilos.accionTexto}>Aprobar y firmar</Text>
                    </TouchableOpacity>
                  ) : null}

                  {/* Comprar es el paso donde la lista se vuelve dinero, y
                      sólo aparece ya firmada: la firma va antes de la compra,
                      no después. */}
                  {esOficina &&
                  !!abierta.aprobacion &&
                  !abierta.compra &&
                  !abierta.pendiente &&
                  !isOffline &&
                  abierta.estado !== 'cerrada' ? (
                    <TouchableOpacity
                      style={[estilos.accion, estilos.accionHueca]}
                      onPress={() => registrarCompra(abierta)}
                    >
                      <Feather name="shopping-cart" size={15} color="#2563EB" />
                      <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>
                        Registrar la compra
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  {abierta.compra ? (
                    <Text style={estilos.pista}>
                      Compra registrada en Gastos Generales
                      {abierta.compra.fecha ? ` el ${comoFechaFirma(abierta.compra.fecha)}` : ''}.
                      El importe se corrige ahí, no aquí.
                    </Text>
                  ) : null}

                  {/* Al residente se le dice por qué no puede mandarla, en vez
                      de dejarlo tocando un botón que no está. */}
                  {!puedeAprobar && !abierta.aprobacion && !abierta.pendiente ? (
                    <Text style={estilos.pista}>
                      Falta que la autorice quien aprueba. Sin esa firma no se puede mandar el
                      material.
                    </Text>
                  ) : null}

                  {/* Cotizar es de oficina y necesita señal: se hace en
                      escritorio con el proveedor al teléfono. */}
                  {esOficina &&
                  !abierta.pendiente &&
                  !isOffline &&
                  abierta.estado !== 'cerrada' ? (
                    <TouchableOpacity
                      style={[estilos.accion, estilos.accionHueca]}
                      onPress={() => abrirCotizar(abierta)}
                    >
                      <Feather name="tag" size={15} color="#2563EB" />
                      <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>
                        {abierta.cotizaciones?.length ? 'Agregar otra cotización' : 'Cotizar'}
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  {sePuedeEditar(abierta) ? (
                    <TouchableOpacity
                      style={[estilos.accion, estilos.accionHueca]}
                      onPress={() => abrirParaEditar(abierta)}
                    >
                      <Feather name="edit-2" size={15} color="#2563EB" />
                      <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>Editar la lista</Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity style={estilos.accion} onPress={() => generarPdf(abierta)}>
                    <Feather name="file-text" size={15} color="#FFF" />
                    <Text style={estilos.accionTexto}>Generar PDF y compartir</Text>
                  </TouchableOpacity>

                  {/* Oficina avisa que ya va en camino; en obra se registra
                      lo que llegó. Son los dos movimientos que hoy se dicen
                      por WhatsApp y se pierden. */}
                  {esOficina &&
                  !abierta.pendiente &&
                  !!abierta.aprobacion &&
                  abierta.estado !== 'camino' &&
                  abierta.estado !== 'cerrada' ? (
                    <TouchableOpacity
                      style={[estilos.accion, estilos.accionHueca]}
                      onPress={() => marcarEnCamino(abierta)}
                    >
                      <Feather name="truck" size={15} color="#2563EB" />
                      <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>Ya se mandó</Text>
                    </TouchableOpacity>
                  ) : null}

                  {!abierta.pendiente && abierta.estado !== 'cerrada' ? (
                    <TouchableOpacity
                      style={[estilos.accion, estilos.accionHueca]}
                      onPress={() => abrirRecibir(abierta)}
                    >
                      <Feather name="package" size={15} color="#2563EB" />
                      <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>Recibir en obra</Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity style={estilos.cerrar} onPress={() => setAbierta(null)}>
                    <Text style={estilos.cerrarTexto}>Cerrar</Text>
                  </TouchableOpacity>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ---------- Recibir en obra ---------- */}
      <Modal
        visible={!!recibiendo}
        animationType="slide"
        transparent
        onRequestClose={() => setRecibiendo(null)}
      >
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setRecibiendo(null)} />
          <View style={estilos.hoja}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {recibiendo ? (
                <>
                  <Text style={estilos.hojaTitulo}>Recibir en obra</Text>
                  <Text style={estilos.hojaSub}>
                    {recibiendo.lista} · semana del {recibiendo.semana}
                  </Text>

                  {recibiendo.renglones.map((r, i) => {
                    const falta = r.cantidad - (r.recibido ?? 0);
                    return (
                      <View key={r.id || i} style={estilos.renglonRecibir}>
                        <Text style={estilos.renglonTexto}>{r.descripcion}</Text>
                        <Text style={estilos.renglonFalta}>
                          {falta > 0
                            ? `Faltaban ${falta} ${r.unidad}`
                            : `Completo · ${r.cantidad} ${r.unidad}`}
                        </Text>
                        {falta > 0 ? (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 }}>
                            <Text style={estilos.renglonLlegaron}>Llegaron</Text>
                            <TextInput
                              style={[estilos.campo, { flex: 1, paddingVertical: 8 }]}
                              keyboardType="numeric"
                              value={llegaron[i] ?? ''}
                              onChangeText={(v) => setLlegaron((previos) => ({ ...previos, [i]: v }))}
                            />
                            <Text style={estilos.renglonLlegaron}>{r.unidad}</Text>
                          </View>
                        ) : null}
                      </View>
                    );
                  })}

                  <Text style={estilos.pista}>
                    Viene lleno con lo que falta. Si llegó menos, corrige el número; lo que no
                    llegue queda pendiente para la siguiente entrega.
                  </Text>

                  <TouchableOpacity
                    style={[estilos.accion, guardando && { opacity: 0.6 }]}
                    onPress={guardarRecibido}
                    disabled={guardando}
                  >
                    {guardando ? (
                      <ActivityIndicator color="#FFF" />
                    ) : (
                      <>
                        <Feather name="check" size={15} color="#FFF" />
                        <Text style={estilos.accionTexto}>Registrar entrada</Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity style={estilos.cerrar} onPress={() => setRecibiendo(null)}>
                    <Text style={estilos.cerrarTexto}>Cancelar</Text>
                  </TouchableOpacity>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ---------- Capturar una cotización ---------- */}
      <Modal
        visible={!!cotizando}
        animationType="slide"
        transparent
        onRequestClose={() => setCotizando(null)}
      >
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setCotizando(null)} />
          <View style={estilos.hoja}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {cotizando ? (
                <>
                  <Text style={estilos.hojaTitulo}>Cotización</Text>
                  <Text style={estilos.hojaSub}>
                    {cotizando.lista} · semana del {cotizando.semana}
                  </Text>

                  <Text style={estilos.etiqueta}>Proveedor</Text>
                  <TextInput
                    style={estilos.campo}
                    value={proveedor}
                    onChangeText={setProveedor}
                    placeholder="Materiales del Centro"
                    placeholderTextColor="#94A3B8"
                    autoCapitalize="words"
                  />

                  <Text style={estilos.etiqueta}>Total cotizado</Text>
                  <TextInput
                    style={estilos.campo}
                    value={totalCotiza}
                    onChangeText={setTotalCotiza}
                    placeholder="0.00"
                    placeholderTextColor="#94A3B8"
                    keyboardType="decimal-pad"
                  />

                  <Text style={estilos.etiqueta}>
                    Renglones que cotizó (de {cotizando.renglones.length})
                  </Text>
                  <TextInput
                    style={estilos.campo}
                    value={cotizados}
                    onChangeText={setCotizados}
                    keyboardType="number-pad"
                  />

                  <Text style={estilos.etiqueta}>Notas</Text>
                  <TextInput
                    style={[estilos.campo, { height: 70, textAlignVertical: 'top' }]}
                    value={notasCotiza}
                    onChangeText={setNotasCotiza}
                    placeholder="Entrega el martes, no maneja varilla del 3…"
                    placeholderTextColor="#94A3B8"
                    multiline
                  />

                  <Text style={estilos.pista}>
                    Viene lleno con todos los renglones. Si el proveedor no cotizó alguno,
                    baja el número: es lo que explica que una salga más barata.
                  </Text>

                  <TouchableOpacity
                    style={[estilos.accion, guardando && { opacity: 0.6 }]}
                    onPress={guardarCotizacion}
                    disabled={guardando}
                  >
                    {guardando ? (
                      <ActivityIndicator color="#FFF" />
                    ) : (
                      <>
                        <Feather name="check" size={15} color="#FFF" />
                        <Text style={estilos.accionTexto}>Guardar cotización</Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity style={estilos.cerrar} onPress={() => setCotizando(null)}>
                    <Text style={estilos.cerrarTexto}>Cancelar</Text>
                  </TouchableOpacity>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ---------- Aprobar y firmar ----------
           Sin ScrollView: el recuadro de firma vive de arrastrar el dedo, y
           dentro de una lista que se desliza la firma sale a pedazos porque
           el scroll se queda con el gesto. Por eso el resumen de arriba es
           corto, para que todo quepa sin tener que deslizar. */}
      <Modal
        visible={!!aprobando}
        animationType="slide"
        transparent
        onRequestClose={() => setAprobando(null)}
      >
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAprobando(null)} />
          <View style={estilos.hoja}>
            {aprobando ? (
              <>
                <Text style={estilos.hojaTitulo}>Aprobar la requisición</Text>
                <Text style={estilos.hojaSub}>
                  {aprobando.lista} · semana del {aprobando.semana}
                </Text>

                {/* Lo que se está autorizando, en una línea. Quien firma tiene
                    que ver el importe sin salirse de aquí: firmar a ciegas es
                    exactamente lo que este paso viene a evitar. */}
                {(() => {
                  const elegida = aprobando.cotizaciones?.find((c) => c.elegida);
                  return (
                    <View style={estilos.aprobarResumen}>
                      <Text style={estilos.aprobarImporte}>
                        {elegida ? comoPesos(elegida.total) : 'Sin importe'}
                      </Text>
                      <Text style={estilos.aprobarDetalle}>
                        {elegida
                          ? `${elegida.proveedor} · ${aprobando.renglones.length} renglones`
                          : `${aprobando.renglones.length} renglones, sin cotización elegida`}
                      </Text>
                    </View>
                  );
                })()}

                <Text style={estilos.etiqueta}>Firma de quien autoriza</Text>
                <View style={estilos.firmaCaja}>
                  <Firma
                    ref={firmaRef}
                    onOK={guardarAprobacion}
                    descriptionText="Firma de quien autoriza"
                    webStyle={`.m-signature-pad--footer { display: none; } body,html { width: 100%; height: 100%; }`}
                    autoClear={false}
                    trimWhitespace
                  />
                </View>

                <Text style={estilos.pista}>
                  Firma como {profile?.name || 'ti'} · {profile?.displayRole || 'tu rol'}. Una vez
                  firmada no se puede cambiar.
                </Text>

                {guardando ? (
                  <ActivityIndicator color="#2563EB" style={{ marginVertical: 14 }} />
                ) : (
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity
                      style={[estilos.accion, estilos.accionHueca, { flex: 1 }]}
                      onPress={() => firmaRef.current?.clearSignature()}
                    >
                      <Feather name="rotate-ccw" size={15} color="#2563EB" />
                      <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>Borrar</Text>
                    </TouchableOpacity>
                    {/* El trazo no está aquí: readSignature se lo pide al
                        recuadro y éste lo entrega por onOK. */}
                    <TouchableOpacity
                      style={[estilos.accion, { flex: 1 }]}
                      onPress={() => firmaRef.current?.readSignature()}
                    >
                      <Feather name="check" size={15} color="#FFF" />
                      <Text style={estilos.accionTexto}>Autorizar</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <TouchableOpacity style={estilos.cerrar} onPress={() => setAprobando(null)}>
                  <Text style={estilos.cerrarTexto}>Cancelar</Text>
                </TouchableOpacity>
              </>
            ) : null}
          </View>
        </View>
      </Modal>

      {/* ---------- La lista nueva ---------- */}
      <Modal visible={nueva} animationType="slide" transparent onRequestClose={() => setNueva(false)}>
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setNueva(false)} />
          <View style={estilos.hoja}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={estilos.hojaTitulo}>
                {editandoLista ? 'Editar la lista' : 'Nueva lista semanal'}
              </Text>
              {editandoLista ? (
                <Text style={estilos.hojaSub}>
                  {editandoLista.lista} · semana del {editandoLista.semana}
                </Text>
              ) : null}

              <Text style={estilos.etiqueta}>Lista</Text>
              {/* El mismo desplegable de bitácora y documentos: adentro trae
                  su «Agregar», que se vuelve un campo ahí mismo. */}
              <SelectorCategoria
                valor={listaElegida}
                alCambiar={setListaElegida}
                modulo="requisiciones"
                categoriasBase={LISTAS_DE_FABRICA}
                projectId={activeProject?.id}
                sinConexion={isOffline}
              />

              <Text style={estilos.etiqueta}>Semana</Text>
              <View style={estilos.campoFijo}>
                <Text style={estilos.campoFijoTexto}>14 al 19 de diciembre de 2026</Text>
                <Feather name="calendar" size={15} color="#64748B" />
              </View>

              <Text style={estilos.etiqueta}>Entregar en obra el</Text>
              <SelectorFecha valor={entrega} alCambiar={setEntrega} textoVacio="Sin fecha" />

              <Text style={estilos.etiqueta}>Solicitante</Text>
              <View style={estilos.campoFijo}>
                <Text style={estilos.campoFijoTexto}>Se guarda solo, con tu nombre</Text>
              </View>

              <View style={estilos.filaRotulo}>
                <Text style={[estilos.etiqueta, { marginBottom: 0 }]}>
                  Renglones{renglones.length > 0 ? ` (${renglones.length})` : ''}
                </Text>
                {renglones.length > 0 ? (
                  <TouchableOpacity onPress={limpiarTodo} style={{ padding: 4 }}>
                    <Text style={estilos.limpiarTexto}>Limpiar todo</Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {renglones.map((r, i) =>
                editando === i ? (
                  <View key={r.descripcion + i}>{formularioRenglon('Guardar', guardarEdicion)}</View>
                ) : (
                  <View key={r.descripcion + i} style={estilos.renglonNuevo}>
                    {/* Tocarlo lo abre: casi siempre se entra a cambiar la cantidad. */}
                    <TouchableOpacity
                      style={{ flex: 1 }}
                      onPress={() => empezarEdicion(i)}
                      accessibilityLabel={`Editar ${r.descripcion}`}
                    >
                      <Text style={estilos.renglonNuevoTexto}>{r.descripcion}</Text>
                      <Text style={estilos.renglonNuevoCantidad}>
                        {r.cantidad} {r.unidad}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setRenglones((previos) => previos.filter((_, n) => n !== i))}
                      style={estilos.quitarRenglon}
                      accessibilityLabel={`Quitar ${r.descripcion}`}
                    >
                      <Feather name="trash-2" size={15} color="#EF4444" />
                    </TouchableOpacity>
                  </View>
                )
              )}

              {renglones.length > 0 && editando === null ? (
                <Text style={estilos.pista}>Toca un renglón para cambiar su cantidad.</Text>
              ) : null}

              {agregando && editando === null ? (
                formularioRenglon('Agregar', agregarRenglon)
              ) : (
                <TouchableOpacity style={estilos.agregarRenglon} onPress={() => setAgregando(true)}>
                  <Feather name="plus" size={15} color="#2563EB" />
                  <Text style={estilos.agregarRenglonTexto}>Agregar renglón</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity style={estilos.agregarRenglon} onPress={copiarSemanaPasada}>
                <Feather name="copy" size={15} color="#2563EB" />
                <Text style={estilos.agregarRenglonTexto}>Traer los de la semana pasada</Text>
              </TouchableOpacity>
              <Text style={estilos.pista}>
                Trae los renglones de la última lista de {listaElegida}. Revisa las cantidades
                antes de mandarla: lo que ya está en bodega no hay que volver a pedirlo.
              </Text>

              <Text style={estilos.etiqueta}>Observaciones</Text>
              <TextInput
                style={[estilos.campo, { height: 80, textAlignVertical: 'top' }]}
                placeholder="Lo que no cabe en los renglones"
                placeholderTextColor="#94A3B8"
                value={observaciones}
                onChangeText={setObservaciones}
                multiline
              />

              <TouchableOpacity
                style={[estilos.accion, guardando && { opacity: 0.6 }]}
                onPress={guardar}
                disabled={guardando}
              >
                {guardando ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <>
                    <Feather name="save" size={15} color="#FFF" />
                    <Text style={estilos.accionTexto}>
                      {editandoLista ? 'Guardar cambios' : 'Guardar requisición'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
              <Text style={estilos.pista}>
                Al guardarla la puedes abrir y generar su PDF para mandarla al grupo.
              </Text>

              <TouchableOpacity style={estilos.cerrar} onPress={cerrarFormulario}>
                <Text style={estilos.cerrarTexto}>Cerrar</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const estilos = StyleSheet.create({
  contenedor: { flex: 1, backgroundColor: '#F8FAFC' },
  encabezado: {
    backgroundColor: '#2563EB',
    paddingTop: 60,
    paddingBottom: 22,
    paddingHorizontal: 20,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  filaSuperior: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rotulo: { color: 'rgba(255,255,255,0.8)', fontSize: 13, fontWeight: '700', letterSpacing: 1 },
  titulo: { color: '#FFF', fontSize: 21, fontWeight: 'bold' },
  obra: { color: 'rgba(255,255,255,0.8)', fontSize: 12, marginTop: 4, fontWeight: '600' },

  /* Botones de dedo, no de mouse: se usan en obra, de pie y con guantes. */
  rotuloFiltros: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  rotuloFiltrosTexto: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748B',
    letterSpacing: 1,
    flex: 1,
  },
  limpiarFiltros: { fontSize: 12, fontWeight: '700', color: '#2563EB' },

  letreroPendiente: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
  },
  letreroPendienteTexto: { color: '#475569', fontSize: 12, fontWeight: '600', flex: 1 },

  /* zIndex para que el menu abierto quede encima de las requisiciones y no
   * detras: el ScrollView de la lista viene despues en el arbol. */
  filtros: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 8,
    zIndex: 20,
  },
  desplegable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  desplegableAbierto: { borderColor: '#2563EB' },
  desplegableRotulo: { fontSize: 10, fontWeight: '800', color: '#94A3B8', letterSpacing: 0.8 },
  desplegableValor: { fontSize: 14, fontWeight: '700', color: '#0F172A', marginTop: 1 },
  menu: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    marginTop: 4,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    overflow: 'hidden',
    zIndex: 40,
    elevation: 8,
    boxShadow: '0px 6px 14px rgba(15, 23, 42, 0.12)',
  },
  menuRenglon: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  menuRenglonActivo: { backgroundColor: '#EFF6FF' },
  menuTexto: { fontSize: 13.5, fontWeight: '600', color: '#334155', flex: 1 },
  menuTextoActivo: { color: '#2563EB', fontWeight: '700' },

  buscador: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  buscadorEntrada: { flex: 1, fontSize: 14, color: '#1E293B' },

  tarjeta: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  tarjetaFila: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tarjetaTitulo: { flex: 1, fontSize: 16, fontWeight: 'bold', color: '#0F172A' },
  sello: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  selloTexto: { fontSize: 11, fontWeight: 'bold' },
  tarjetaSemana: { fontSize: 13, color: '#475569', marginTop: 5 },
  tarjetaPie: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 },
  dato: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  datoTexto: { fontSize: 12, color: '#64748B' },
  vacio: { textAlign: 'center', color: '#94A3B8', fontSize: 13, marginVertical: 24 },

  botonNueva: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#2563EB',
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 8,
  },
  botonNuevaTexto: { color: '#FFF', fontSize: 14, fontWeight: 'bold' },

  fondo: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'center', padding: 18 },
  hoja: { backgroundColor: '#FFF', borderRadius: 22, padding: 20, maxHeight: '88%' },
  hojaTitulo: { fontSize: 19, fontWeight: 'bold', color: '#0F172A' },
  hojaSub: { fontSize: 13, color: '#64748B', marginTop: 3, marginBottom: 14 },

  datosCaja: { backgroundColor: '#F8FAFC', borderRadius: 12, padding: 12, gap: 4 },
  datoLinea: { fontSize: 13, color: '#334155' },
  datoEtiqueta: { fontWeight: '700', color: '#475569' },

  seccion: { fontSize: 12, fontWeight: '800', color: '#64748B', letterSpacing: 0.8, marginTop: 18, marginBottom: 8 },

  renglon: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  renglonNo: { fontSize: 12, fontWeight: '700', color: '#94A3B8', width: 16 },
  renglonTexto: { fontSize: 13.5, color: '#1E293B', lineHeight: 18 },
  renglonRecibido: { fontSize: 11.5, color: '#047857', marginTop: 3, fontWeight: '600' },
  renglonCantidad: { fontSize: 13, fontWeight: '700', color: '#2563EB', minWidth: 58, textAlign: 'right' },

  renglonRecibir: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  renglonFalta: { fontSize: 11.5, color: '#64748B', marginTop: 3, fontWeight: '600' },
  renglonLlegaron: { fontSize: 12.5, color: '#475569', fontWeight: '700' },

  cotiza: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  cotizaMejor: { borderColor: '#A7F3D0', backgroundColor: '#F0FDF4' },
  cotizaProveedor: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  cotizaRenglones: { fontSize: 12, color: '#64748B', marginTop: 2 },
  /* Ámbar, el mismo de "espera algo": cotizó de menos y por eso parece barata. */
  cotizaFalta: { color: '#B45309', fontWeight: '700' },
  cotizaNotas: { fontSize: 12, color: '#64748B', marginTop: 4, fontStyle: 'italic' },
  cotizaTotal: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  cotizaSello: { fontSize: 10, fontWeight: '800', color: '#047857', marginTop: 2, letterSpacing: 0.5 },

  /* La aprobación ya firmada. Verde como lo cerrado: una vez firmada no se
   * vuelve a tocar, es lo único de esta pantalla que de verdad es definitivo. */
  aprobacion: {
    borderWidth: 1,
    borderColor: '#A7F3D0',
    backgroundColor: '#F0FDF4',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    alignItems: 'center',
  },
  aprobacionFila: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  aprobacionTitulo: { fontSize: 12, fontWeight: '800', color: '#047857', letterSpacing: 0.5 },
  /* El trazo llega recortado y con su propia proporción: va con 'contain'
   * porque estirarlo deforma la firma de una persona. */
  aprobacionTrazo: { width: '70%', height: 54 },
  aprobacionNombre: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
    marginTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#0F172A',
    paddingTop: 4,
    paddingHorizontal: 18,
  },
  aprobacionDato: { fontSize: 11.5, color: '#64748B' },
  aprobacionFolio: { fontSize: 10, color: '#94A3B8', marginTop: 4, letterSpacing: 0.5 },

  /* Lo que se está autorizando, arriba del recuadro de firma. */
  aprobarResumen: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
    alignItems: 'center',
  },
  aprobarImporte: { fontSize: 20, fontWeight: '800', color: '#0F172A' },
  aprobarDetalle: { fontSize: 12, color: '#64748B', marginTop: 2, textAlign: 'center' },
  /* Alto fijo: el recuadro de firma mide el espacio que le dan, y con alto
   * automático se queda en cero y no se puede firmar nada. */
  firmaCaja: {
    height: 180,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    backgroundColor: '#FFF',
    overflow: 'hidden',
    marginBottom: 8,
  },

  accion: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#2563EB',
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 14,
  },
  accionHueca: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#2563EB', marginTop: 8 },
  accionTexto: { color: '#FFF', fontSize: 14, fontWeight: 'bold' },

  cerrar: { paddingVertical: 12, alignItems: 'center', marginTop: 6 },
  cerrarTexto: { color: '#64748B', fontSize: 13, fontWeight: '600' },

  etiqueta: { fontSize: 13, color: '#475569', fontWeight: '600', marginBottom: 6, marginTop: 14 },
  campo: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    fontSize: 14,
    color: '#0F172A',
  },
  campoFijo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  campoFijoTexto: { fontSize: 14, color: '#475569' },

  filaRotulo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    marginBottom: 6,
  },
  limpiarTexto: { color: '#EF4444', fontSize: 12.5, fontWeight: '700' },

  renglonNuevo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 7,
  },
  renglonNuevoTexto: { fontSize: 13.5, color: '#1E293B', lineHeight: 18 },
  renglonNuevoCantidad: { fontSize: 12, fontWeight: '700', color: '#2563EB', marginTop: 2 },
  quitarRenglon: { padding: 6 },

  cajaRenglon: {
    borderWidth: 1,
    borderColor: '#BFDBFE',
    backgroundColor: '#F8FAFF',
    borderRadius: 14,
    padding: 12,
    marginBottom: 8,
  },
  sugerencia: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginTop: 6,
  },
  sugerenciaTexto: { flex: 1, fontSize: 12.5, color: '#334155', lineHeight: 16 },
  sugerenciaUnidad: { fontSize: 11, fontWeight: '700', color: '#64748B' },

  accionChica: {
    backgroundColor: '#2563EB',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  accionChicaTexto: { color: '#FFF', fontSize: 13, fontWeight: 'bold' },
  cancelarChico: { paddingVertical: 11, paddingHorizontal: 16, alignItems: 'center' },
  cancelarChicoTexto: { color: '#64748B', fontSize: 13, fontWeight: '600' },

  pista: { fontSize: 11.5, color: '#64748B', lineHeight: 16, marginTop: 2 },

  agregarRenglon: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#93C5FD',
    borderRadius: 12,
    paddingVertical: 12,
    marginBottom: 8,
  },
  agregarRenglonTexto: { color: '#2563EB', fontSize: 13, fontWeight: '700' },
});
